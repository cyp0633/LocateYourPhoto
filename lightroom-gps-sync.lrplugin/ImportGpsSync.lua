local LrApplication = import "LrApplication"
local LrDialogs = import "LrDialogs"
local LrLogger = import "LrLogger"
local LrFunctionContext = import "LrFunctionContext"
local LrTasks = import "LrTasks"
local LrProgressScope = import "LrProgressScope"

local logger = LrLogger("LightroomGpsSync")
logger:enable("logfile")

local diagnosticLines = {}

local function log(message)
    local text = tostring(message)
    logger:trace(text)
    table.insert(diagnosticLines, text)
end

local function splitTab(line)
    local fields = {}
    local start = 1
    while true do
        local pos = string.find(line, "\t", start, true)
        if not pos then
            table.insert(fields, string.sub(line, start))
            break
        end
        table.insert(fields, string.sub(line, start, pos - 1))
        start = pos + 1
    end
    return fields
end

local function readRecords(tsvPath)
    local file = io.open(tsvPath, "r")
    if not file then
        error("Cannot open TSV: " .. tsvPath)
    end

    local records = {}
    local lineNo = 0
    for line in file:lines() do
        lineNo = lineNo + 1
        if lineNo > 1 and line ~= "" then
            local fields = splitTab(line)
            local photoPath = fields[1]
            local lat = tonumber(fields[2])
            local lon = tonumber(fields[3])
            local elevation = tonumber(fields[4])
            if photoPath and lat and lon then
                table.insert(records, {
                    path = photoPath,
                    latitude = lat,
                    longitude = lon,
                    elevation = elevation,
                })
            end
        end
    end
    file:close()
    return records
end

local function pathCandidates(path)
    local candidates = { path }
    local backslash = string.gsub(path, "/", "\\")
    if backslash ~= path then
        table.insert(candidates, backslash)
    end
    local slash = string.gsub(path, "\\", "/")
    if slash ~= path then
        table.insert(candidates, slash)
    end
    return candidates
end

local function normalizePath(path)
    local normalized = string.gsub(path or "", "\\", "/")
    normalized = string.lower(normalized)
    normalized = string.gsub(normalized, "^([a-z]):/*", "%1:/")
    normalized = string.gsub(normalized, "/+", "/")
    return normalized
end

local function basename(path)
    local normalized = string.gsub(path or "", "\\", "/")
    return string.match(normalized, "([^/]+)$") or normalized
end

local function dirname(path)
    local normalized = string.gsub(path or "", "\\", "/")
    return string.match(normalized, "^(.*)/[^/]*$") or "."
end

local function writeDiagnostics(tsvPath)
    local dir = dirname(tsvPath)
    local name = "lightroom-gps-sync-diagnostics-" .. os.date("%Y%m%d-%H%M%S") .. ".txt"
    local diagnosticPath = dir .. "/" .. name
    local file = io.open(diagnosticPath, "w")
    if file then
        for _, line in ipairs(diagnosticLines) do
            file:write(line)
            file:write("\n")
        end
        file:close()
        return diagnosticPath
    end
    return nil
end

local function buildPhotoIndex(catalog)
    local byPath = {}
    local byName = {}
    local photos = catalog:getAllPhotos()
    local samplePaths = {}
    local pathCount = 0

    log("Catalog photos: " .. tostring(#photos))

    for _, photo in ipairs(photos) do
        local rawPath = nil
        if not rawPath then
            local ok, value = pcall(function()
                return photo:getRawMetadata("path")
            end)
            if ok then
                rawPath = value
            end
        end
        if not rawPath then
            local ok, value = pcall(function()
                return photo.path
            end)
            if ok then
                rawPath = value
            end
        end
        if rawPath then
            local key = normalizePath(rawPath)
            byPath[key] = photo
            local name = string.lower(basename(rawPath))
            byName[name] = byName[name] or {}
            table.insert(byName[name], photo)
            pathCount = pathCount + 1
            if #samplePaths < 20 then
                table.insert(samplePaths, tostring(rawPath))
            end
        end
    end
    log("Indexed paths: " .. tostring(pathCount))
    for i, sample in ipairs(samplePaths) do
        log("Catalog sample " .. tostring(i) .. ": " .. sample)
    end
    return byPath, byName
end

local function findPhoto(catalog, byPath, byName, photoPath)
    local candidateLogs = {}
    for _, candidate in ipairs(pathCandidates(photoPath)) do
        local indexed = byPath[normalizePath(candidate)]
        if indexed then
            return indexed, "path-index"
        end

        local ok, photo = pcall(function()
            return catalog:findPhotoByPath(candidate, false)
        end)
        if ok and photo then
            return photo, "findPhotoByPath false"
        elseif not ok then
            table.insert(candidateLogs, "findPhotoByPath false error for " .. candidate .. ": " .. tostring(photo))
        end

        ok, photo = pcall(function()
            return catalog:findPhotoByPath(candidate)
        end)
        if ok and photo then
            return photo, "findPhotoByPath default"
        elseif not ok then
            table.insert(candidateLogs, "findPhotoByPath default error for " .. candidate .. ": " .. tostring(photo))
        end
    end

    local sameName = byName[string.lower(basename(photoPath))]
    if sameName and #sameName == 1 then
        return sameName[1], "unique-filename"
    end

    if sameName then
        table.insert(candidateLogs, "filename candidates for " .. basename(photoPath) .. ": " .. tostring(#sameName))
    else
        table.insert(candidateLogs, "filename candidates for " .. basename(photoPath) .. ": 0")
    end

    return nil, table.concat(candidateLogs, " | ")
end

local function importGps(tsvPath, context)
    diagnosticLines = {}
    local catalog = LrApplication.activeCatalog()
    local records = readRecords(tsvPath)
    log("TSV: " .. tostring(tsvPath))
    log("Records: " .. tostring(#records))
    if #records == 0 then
        LrDialogs.message("Lightroom GPS Sync", "No valid GPS records found in the TSV file.", "info")
        return
    end

    local progress = LrProgressScope {
        title = "Syncing GPS to Lightroom catalog",
        caption = "Preparing...",
        functionContext = context,
    }

    local updated = 0
    local missing = 0
    local failed = 0
    local missingExamples = {}
    local missingDetails = {}
    local matchMethods = {}
    local byPath = nil
    local byName = nil

    catalog:withWriteAccessDo("Import GPS coordinates", function()
        byPath, byName = buildPhotoIndex(catalog)

        for i, record in ipairs(records) do
            if progress:isCanceled() then
                break
            end

            progress:setPortionComplete(i - 1, #records)
            progress:setCaption(string.format("%d / %d", i, #records))

            local photo, method = findPhoto(catalog, byPath, byName, record.path)
            if not photo then
                missing = missing + 1
                if #missingExamples < 5 then
                    table.insert(missingExamples, record.path)
                end
                if #missingDetails < 20 then
                    table.insert(missingDetails, record.path .. " | normalized=" .. normalizePath(record.path) .. " | " .. tostring(method))
                end
            else
                matchMethods[method] = (matchMethods[method] or 0) + 1
                local ok = pcall(function()
                    photo:setRawMetadata("gps", {
                        latitude = record.latitude,
                        longitude = record.longitude,
                    })
                    if record.elevation then
                        photo:setRawMetadata("gpsAltitude", record.elevation)
                    end
                end)

                if ok then
                    updated = updated + 1
                else
                    failed = failed + 1
                end
            end
        end
    end)

    progress:done()

    for method, count in pairs(matchMethods) do
        log("Matched by " .. tostring(method) .. ": " .. tostring(count))
    end
    log("Updated: " .. tostring(updated))
    log("Not found: " .. tostring(missing))
    log("Failed: " .. tostring(failed))
    for i, detail in ipairs(missingDetails) do
        log("Missing detail " .. tostring(i) .. ": " .. detail)
    end
    local diagnosticPath = writeDiagnostics(tsvPath)

    local extra = ""
    if #missingExamples > 0 then
        extra = "\n\nFirst missing paths:\n" .. table.concat(missingExamples, "\n")
    end
    if diagnosticPath then
        extra = extra .. "\n\nDiagnostic log:\n" .. diagnosticPath
    end

    LrDialogs.message(
        "Lightroom GPS Sync",
        string.format("Updated: %d\nNot found: %d\nFailed: %d%s\n\nIf the Metadata panel does not refresh immediately, switch photos or restart Lightroom.", updated, missing, failed, extra),
        "info"
    )
end

LrFunctionContext.postAsyncTaskWithContext("Lightroom GPS Sync", function(context)
    LrDialogs.attachErrorDialogToFunctionContext(context)

    local result = LrDialogs.runOpenPanel {
        title = "Choose Lightroom GPS Sync TSV",
        canChooseFiles = true,
        canChooseDirectories = false,
        allowsMultipleSelection = false,
        fileTypes = { "tsv" },
    }

    if result and result[1] then
        local ok, err = LrTasks.pcall(function()
            importGps(result[1], context)
        end)
        if not ok then
            LrDialogs.message("Lightroom GPS Sync failed", tostring(err), "critical")
        end
    end
end)
