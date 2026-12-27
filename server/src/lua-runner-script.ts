/**
 * Embedded Lua runtime shared by the system `lua` backend and the wasmoon
 * fallback. The prelude captures print/io.write with source lines, formats
 * value probes, and emits protocol messages. Native Lua writes the messages to
 * stdout (prefixed with ASCII RS); wasmoon injects `__easylog_emit_raw`.
 */
export const LUA_PRELUDE = String.raw`-- EasyLog Lua runtime prelude.
local __easylog_raw_io_write = io and io.write or nil

local state = {
  id = 0,
  filename = "",
  code = "",
  line_counts = {},
  line_overflow = {},
  total = 0,
  total_overflow = false,
}

local function safe_tostring(value)
  local ok, text = pcall(tostring, value)
  if ok then return text end
  return "<unprintable>"
end

local function single_line(text)
  local out = safe_tostring(text)
  out = out:gsub("\r\n", "\n"):gsub("\r", "\n")
  out = out:gsub("%s*\n%s*", " ⏎ ")
  out = out:gsub("\t", "  ")
  out = out:gsub("^%s+", ""):gsub("%s+$", "")
  if #out > 240 then out = out:sub(1, 239) .. "…" end
  return out
end

local function cap_text(text)
  local value = safe_tostring(text)
  local suffix = "\n… output truncated"
  if #value > 50000 then
    return value:sub(1, 50000 - #suffix) .. suffix
  end
  return value
end

local function json_escape(value)
  return (safe_tostring(value):gsub('[%c\\"]', function(ch)
    if ch == '"' then return '\\"' end
    if ch == "\\" then return "\\\\" end
    if ch == "\n" then return "\\n" end
    if ch == "\r" then return "\\r" end
    if ch == "\t" then return "\\t" end
    return string.format("\\u%04x", string.byte(ch))
  end))
end

local function is_array(tbl)
  local count, highest = 0, 0
  for key in pairs(tbl) do
    if type(key) ~= "number" or key < 1 or key ~= math.floor(key) then
      return false, 0
    end
    count = count + 1
    if key > highest then highest = key end
  end
  return highest == count, count
end

local function json_encode(value)
  local kind = type(value)
  if kind == "nil" then
    return "null"
  elseif kind == "boolean" then
    return value and "true" or "false"
  elseif kind == "number" then
    if value ~= value or value == math.huge or value == -math.huge then return "null" end
    return tostring(value)
  elseif kind == "string" then
    return '"' .. json_escape(value) .. '"'
  elseif kind == "table" then
    local array, count = is_array(value)
    if array and count > 0 then
      local parts = {}
      for index = 1, count do parts[index] = json_encode(value[index]) end
      return "[" .. table.concat(parts, ",") .. "]"
    end
    local keys = {}
    for key in pairs(value) do keys[#keys + 1] = key end
    table.sort(keys, function(a, b) return safe_tostring(a) < safe_tostring(b) end)
    local parts = {}
    for _, key in ipairs(keys) do
      parts[#parts + 1] = '"' .. json_escape(key) .. '":' .. json_encode(value[key])
    end
    return "{" .. table.concat(parts, ",") .. "}"
  end
  return "null"
end

if __easylog_emit_raw == nil then
  __easylog_emit_raw = function(json)
    if __easylog_raw_io_write then
      __easylog_raw_io_write("\30", json, "\n")
      if io and io.stdout then io.stdout:flush() end
    end
  end
end

local function send_message(message)
  local ok, encoded = pcall(json_encode, message)
  if ok then __easylog_emit_raw(encoded) end
end

local function send_event(event)
  send_message({ type = "events", id = state.id, events = { event } })
end

local function emit_event(event)
  local line = math.floor(tonumber(event.line) or 0)
  if line < 0 then line = 0 end
  event.line = line
  event.column = math.max(0, math.floor(tonumber(event.column) or 0))
  event.kind = event.kind or "log"

  if event.kind ~= "info" then
    if state.total >= 5000 then
      if not state.total_overflow then
        state.total_overflow = true
        send_event({
          kind = "info",
          line = 0,
          column = 0,
          preview = "EasyLog: too much output — remaining output was suppressed",
          text = "EasyLog stopped recording output after 5000 entries to keep the editor responsive. Remaining output was suppressed.",
        })
      end
      return
    end
    local count = state.line_counts[line] or 0
    if count >= 40 then
      if not state.line_overflow[line] then
        state.line_overflow[line] = true
        state.total = state.total + 1
        send_event({
          kind = "info",
          line = line,
          column = event.column,
          preview = "… more output on this line was suppressed",
          text = "Only the first 40 outputs on a line are shown. Remaining output on this line was suppressed.",
        })
      end
      return
    end
    state.line_counts[line] = count + 1
    state.total = state.total + 1
  end

  event.preview = single_line(event.preview or "")
  if event.preview == "" then event.preview = "(empty)" end
  event.text = cap_text(event.text or "")
  send_event(event)
end

local function compare_keys(a, b)
  local ta, tb = type(a), type(b)
  if ta ~= tb then
    local order = { number = 1, string = 2, boolean = 3 }
    return (order[ta] or 4) < (order[tb] or 4)
  end
  if ta == "number" or ta == "string" then return a < b end
  return safe_tostring(a) < safe_tostring(b)
end

local __easylog_keywords = {}
for word in ("and break do else elseif end false for function goto if in local nil not or repeat return then true until while"):gmatch("%S+") do
  __easylog_keywords[word] = true
end

local function quote_string(value)
  local quoted = string.format("%q", value)
  return (quoted:gsub("\\\n", "\\n"))
end

local function format_key(key)
  if type(key) == "string" then
    if key:match("^[%a_][%w_]*$") and not __easylog_keywords[key] then
      return key
    end
    return "[" .. quote_string(key) .. "]"
  end
  return "[" .. safe_tostring(key) .. "]"
end

local function repr(value, indent, depth, seen)
  local kind = type(value)
  if kind == "string" then
    return quote_string(value)
  elseif kind == "nil" or kind == "boolean" or kind == "number" then
    return tostring(value)
  elseif kind ~= "table" then
    return safe_tostring(value)
  end
  seen = seen or {}
  if seen[value] then return "<cycle>" end
  depth = depth or 0
  if depth >= 6 then return "{...}" end
  seen[value] = true

  local keys = {}
  for key in pairs(value) do keys[#keys + 1] = key end
  table.sort(keys, compare_keys)
  if #keys == 0 then
    seen[value] = nil
    return "{}"
  end
  local first_key = keys[1]
  local sequence = type(first_key) == "number" and first_key == 1
  if sequence then
    for index, key in ipairs(keys) do
      if key ~= index then sequence = false; break end
    end
  end

  local limit = math.min(#keys, 100)
  local child_indent = indent and (indent .. "  ") or nil
  local parts = {}
  for index = 1, limit do
    local key = keys[index]
    local rendered = repr(value[key], child_indent, depth + 1, seen)
    if sequence then
      parts[index] = rendered
    else
      parts[index] = format_key(key) .. " = " .. rendered
    end
  end
  if #keys > limit then parts[#parts + 1] = "…" end
  seen[value] = nil

  local joined = table.concat(parts, ", ")
  if indent and joined:find("\n", 1, true) then
    return "{\n" .. indent .. "  " .. table.concat(parts, ",\n" .. indent .. "  ") .. "\n" .. indent .. "}"
  end
  if sequence then return "{ " .. joined .. " }" end
  return "{ " .. joined .. " }"
end

local function type_names(args)
  local names, seen = {}, {}
  for index = 1, args.n do
    local name = type(args[index])
    if not seen[name] then
      seen[name] = true
      names[#names + 1] = name
    end
  end
  return table.concat(names, " · ")
end

local function easylog_print(...)
  local args = table.pack(...)
  local info = debug and debug.getinfo and debug.getinfo(2, "l") or nil
  local line = (info and info.currentline or 1) - 1
  local parts = {}
  for index = 1, args.n do
    local value = args[index]
    if type(value) == "string" then
      parts[#parts + 1] = value
    elseif type(value) == "table" then
      parts[#parts + 1] = repr(value, nil, 0, {})
    else
      parts[#parts + 1] = safe_tostring(value)
    end
  end
  local text = table.concat(parts, "\t")
  if text == "" then text = "(empty log)" end
  emit_event({
    kind = "log",
    line = line,
    column = 0,
    method = "log",
    preview = text,
    text = text,
    textLanguage = "text",
    dataType = type_names(args),
  })
end

if io and io.write then
  io.write = function(...)
    local info = debug and debug.getinfo and debug.getinfo(2, "l") or nil
    local line = (info and info.currentline or 1) - 1
    local parts = {}
    for index = 1, select("#", ...) do
      parts[#parts + 1] = safe_tostring(select(index, ...))
    end
    local text = table.concat(parts, "")
    if text ~= "" then
      emit_event({
        kind = "log",
        line = line,
        column = 0,
        method = "log",
        preview = text,
        text = text,
        textLanguage = "text",
        dataType = "string",
      })
    end
    return io.stdout
  end
end

print = easylog_print

function __easylog_probe(line, name, value)
  local compact = repr(value, nil, 0, {})
  local detail = repr(value, "", 0, {})
  local label = name ~= nil and tostring(name) or ""
  local event = {
    kind = "value",
    line = line,
    column = 0,
    preview = label ~= "" and (label .. " = " .. compact) or compact,
    text = detail,
    textLanguage = "lua",
    dataType = type(value),
  }
  if label ~= "" then event.name = label end
  emit_event(event)
end

local function format_syntax_error(message, code)
  local where, line_number, rest = safe_tostring(message):match("^(.-):(%d+):%s*(.*)$")
  local line0 = line_number and (tonumber(line_number) - 1) or 0
  local clean = rest or safe_tostring(message)
  local source, index = "", 0
  for text in (code .. "\n"):gmatch("(.-)\n") do
    if index == line0 then source = text; break end
    index = index + 1
  end
  local token = clean:match("near '(.-)'") or clean:match('near "(.-)"')
  local column
  if token and token ~= "" then
    local start = source:find(token, 1, true)
    if start then column = start - 1 end
  end
  local width = string.len(tostring(line0 + 1))
  local detail = {
    string.format("%s:%d: %s", where or state.filename, line0 + 1, clean),
    "",
    string.format("> %s | %s", tostring(line0 + 1), source),
  }
  if column then
    detail[#detail + 1] = string.format("  %s | %s^", string.rep(" ", width), string.rep(" ", column))
  end
  return line0, clean, table.concat(detail, "\n")
end

function __easylog_run(id, filename, code)
  state.id = tonumber(id) or 0
  state.filename = safe_tostring(filename or "scratch.lua")
  state.code = safe_tostring(code or "")
  state.line_counts = {}
  state.line_overflow = {}
  state.total = 0
  state.total_overflow = false

  local env = setmetatable({}, { __index = _G })
  env._G = env
  local chunk, load_error = load(state.code, "@" .. state.filename, "t", env)
  if not chunk then
    local line0, message, detail = format_syntax_error(load_error, state.code)
    emit_event({
      kind = "error",
      line = line0,
      column = 0,
      endLine = line0,
      endColumn = 1000000,
      preview = "syntax error: " .. message,
      text = detail,
    })
  else
    local function handler(err)
      local text = safe_tostring(err)
      if debug and debug.traceback then
        return debug.traceback(text, 2)
      end
      return text
    end
    local ok, err = xpcall(chunk, handler)
    if not ok then
      local text = safe_tostring(err)
      local first, traceback = text:match("^(.-)\n(.*)$")
      first = first or text
      local _, line_number, rest = first:match("^(.-):(%d+):%s*(.*)$")
      local line0 = line_number and (tonumber(line_number) - 1) or 0
      local preview = rest or first
      local detail = text
      if traceback and traceback ~= "" and rest then
        detail = preview .. "\n" .. traceback
      end
      emit_event({
        kind = "error",
        line = line0,
        column = 0,
        endLine = line0,
        endColumn = 1000000,
        preview = preview,
        text = detail,
      })
    end
  end
  send_message({ type = "topLevelSettled", id = state.id })
  send_message({ type = "settled", id = state.id })
end
`;

/**
 * Standalone runner for a system `lua` process:
 *   lua runner.lua <code-file> <run-id> <filename>
 */
export const LUA_NATIVE_RUNNER_SCRIPT = `${LUA_PRELUDE}
local code_path, id, filename = arg[1], tonumber(arg[2]) or 1, arg[3]
local handle = assert(io.open(code_path, "r"))
local source = handle:read("a")
handle:close()
__easylog_run(id, filename, source)
`;
