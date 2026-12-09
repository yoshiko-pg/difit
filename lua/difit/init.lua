-- difit for Rex: palette actions that open a difit review in a pane beside the
-- focused one, and Cmd shortcuts that reach the review page instead of Rex.
--
-- Load it with Amber (`{ "yoshiko-pg/difit" }`), or let `difit rex install` add
-- it to init.lua. Rex runs Lua 5.1, and calls setup on every config load,
-- reload and `rex config check`, so setup only registers actions and keys.
--
-- The pane directory lookup and the split follow leaf's plugin
-- (github.com/DeepanshuMishraa/leaf, MIT); see THIRD_PARTY_NOTICES.md.
--
-- Options, all optional:
--   bin          argv that starts difit. Default { "difit" }, found on the PATH
--                your shell's startup files set. An absolute first entry, as
--                the installer writes, starts directly with no shell.
--   split        { direction = "horizontal"|"vertical", side = "after"|"before" }.
--                Default: right of the focused pane.
--   fit          "text" (default) or "width": how the page is scaled to the pane.
--   keys         short action name -> key, e.g. { review = "cmd+shift+d" }
--                binds difit_review.
--   passthrough  true (default) sends Cmd+C, Cmd+X, Cmd+A, Cmd+Z, Shift+Cmd+Z
--                and the font-size keys to a focused difit pane, so they act on
--                the page; elsewhere they keep doing what Rex does. false
--                leaves those keys alone; Alt+<key> still works in the pane.
--   options_file a Lua file returning a table of these options, merged over the
--                rest. The installer points it at <config dir>/difit.lua so
--                your options survive a reinstall.

local M = {}

local TERMINAL = "com.superlogical.terminal"
local SHELL_FLAVOR = "com.superlogical.terminal.shell"
local GIT_TIMEOUT_S = 10
-- A key waits on this, so a client that doesn't answer must not stall typing for long.
local PERFORM_TIMEOUT_MS = 2000

-- Each chord the difit pane maps to a browser action, and what Rex does with it
-- elsewhere. Rex has no action for cut, undo or redo, and an unbound key goes to
-- the terminal, so those always return false and Rex sends them on.
local PASSTHROUGH = {
  { key = "cmd+c", action = "pane.copy" },
  { key = "cmd+x" },
  { key = "cmd+a", action = "pane.select_all" },
  { key = "cmd+z" },
  { key = "shift+cmd+z" },
  { key = "cmd+=", action = "client.font.increase" },
  { key = "shift+cmd+=", action = "client.font.increase" },
  { key = "cmd+-", action = "client.font.decrease" },
  { key = "cmd+[Digit0]", action = "client.font.reset" },
}

local function fail(message)
  error("difit: " .. message, 0)
end

local function append(list, ...)
  for i = 1, select("#", ...) do
    list[#list + 1] = (select(i, ...))
  end
  return list
end

local function copy(list)
  local out = {}
  for i, value in ipairs(list) do
    out[i] = value
  end
  return out
end

local function is_string_list(value)
  if type(value) ~= "table" or #value == 0 then return false end
  for _, item in ipairs(value) do
    if type(item) ~= "string" or item == "" then return false end
  end
  return true
end

-- `pwd` reports what the shell sent with OSC 7: usually file://host/path, percent-encoded.
local function file_path(reported)
  if type(reported) ~= "string" or reported == "" then return nil end
  if reported:sub(1, 7) ~= "file://" then return reported end
  local path = reported:match("^file://[^/]*(/.*)$")
  if path == nil then return nil end
  return (path:gsub("%%(%x%x)", function(hex)
    return string.char(tonumber(hex, 16))
  end))
end

-- Where the program in front of the pane works, which follows `cd` in shells
-- that don't report it; else what the shell last reported.
local function pane_cwd(block_id)
  local info = rex.block.call(TERMINAL, "process", { block_id = block_id })
  if type(info) == "table" and type(info.foreground) == "table" then
    local dir = info.foreground.cwd
    if type(dir) == "string" and dir ~= "" then return dir end
  end
  local reported = rex.block.call(TERMINAL, "pwd", { block_id = block_id })
  if type(reported) == "table" then return file_path(reported.pwd) end
  return nil
end

local function git(dir, ...)
  local result, err = rex.exec(append({ "git" }, ...), { cwd = dir, timeout = GIT_TIMEOUT_S })
  if result == nil then fail("couldn't run git: " .. tostring(err)) end
  return result
end

-- The VS Code extension's rule: review uncommitted work when there is some,
-- else the last commit. Untracked files alone don't count.
local function default_target(dir)
  local status = git(dir, "status", "--porcelain", "--untracked-files=no")
  if not status.ok then fail("git status failed in " .. dir .. ": " .. status.stderr) end
  if status.stdout:match("%S") then return "." end
  return "HEAD"
end

local function read_options_file(path)
  local handle = io.open(path, "r")
  if handle == nil then return nil end
  handle:close()
  local ok, result = pcall(dofile, path)
  if not ok then return nil, tostring(result) end
  if type(result) ~= "table" then return nil, path .. " must return a table of options" end
  return result
end

local function normalize(opts)
  local config = {
    bin = { "difit" },
    direction = "horizontal",
    side = "after",
    fit = "text",
    keys = {},
    passthrough = true,
  }
  if is_string_list(opts.bin) then config.bin = copy(opts.bin) end
  if type(opts.split) == "table" then
    if opts.split.direction == "horizontal" or opts.split.direction == "vertical" then
      config.direction = opts.split.direction
    end
    if opts.split.side == "after" or opts.split.side == "before" then
      config.side = opts.split.side
    end
  end
  if opts.fit == "text" or opts.fit == "width" then config.fit = opts.fit end
  if type(opts.keys) == "table" then config.keys = opts.keys end
  if opts.passthrough == false then config.passthrough = false end
  return config
end

local function open_review(config, ctx, review_args)
  if config.problem ~= nil then fail(config.problem) end
  if ctx.server ~= nil then fail("the review pane needs a session on this Mac") end
  if ctx.block_id == nil then fail("focus a terminal pane inside a git repository first") end
  local dir = pane_cwd(ctx.block_id)
  if dir == nil then fail("couldn't tell which directory the focused pane is in") end
  if not git(dir, "rev-parse", "--show-toplevel").ok then
    fail(dir .. " is not inside a git repository")
  end
  if review_args == nil then review_args = { default_target(dir) } end

  local command = append(copy(config.bin), "rex", "pane")
  append(command, unpack(review_args))
  append(command, "--hold", "--fit", config.fit)

  local options = { command = command, cwd = dir }
  if config.bin[1]:sub(1, 1) == "/" then
    -- No login wrapper either, as `rex split --shell none` does: difit is then
    -- the pane's own process.
    options.shell = "none"
    options.login = false
  else
    -- Version managers such as mise and nvm usually put node on the PATH from
    -- ~/.zshrc, which only an interactive shell reads.
    options.interactive = true
  end

  local result, err = rex.session.new_split{
    anchor_id = ctx.block_id,
    direction = config.direction,
    side = config.side,
    focus = true,
    layout = { block = { flavor = SHELL_FLAVOR, label = "difit", options = options } },
  }
  if result == nil then fail("couldn't open a pane: " .. tostring(err)) end
  local ids = result.block_ids
  if type(ids) == "table" and ids[1] ~= nil then return { block_id = ids[1] } end
end

local ACTIONS = {
  {
    short = "review",
    title = "difit: Review Changes",
    description = "Review uncommitted changes when there are any, else the last commit. "
      .. "Pass target and compare to choose, as on the difit command line.",
    keywords = "diff git review changes commit compare",
    args = { target = "string?", compare = "string?" },
    review_args = function(args)
      if args.target == nil and args.compare == nil then return nil end
      local list = { args.target or "HEAD" }
      if args.compare ~= nil then list[2] = args.compare end
      return list
    end,
  },
  {
    short = "review_uncommitted",
    title = "difit: Review Uncommitted Changes",
    description = "Review staged and unstaged changes against HEAD.",
    keywords = "diff git review uncommitted working tree changes dirty",
    review_args = function() return { "." } end,
  },
  {
    short = "review_staged",
    title = "difit: Review Staged Changes",
    description = "Review what the next commit will contain.",
    keywords = "diff git review staged index cached",
    review_args = function() return { "staged" } end,
  },
  {
    short = "review_working",
    title = "difit: Review Unstaged Changes",
    description = "Review changes in the working tree that aren't staged.",
    keywords = "diff git review working unstaged changes",
    review_args = function() return { "working" } end,
  },
  {
    short = "review_head",
    title = "difit: Review Last Commit",
    description = "Review the changes HEAD made.",
    keywords = "diff git review head last commit",
    review_args = function() return { "HEAD" } end,
  },
  {
    short = "review_pr",
    title = "difit: Review GitHub Pull Request",
    description = "Review a pull request by URL. Needs gh or a GitHub token, as difit --pr does.",
    keywords = "diff git review github pull request pr",
    args = { url = "string" },
    review_args = function(args) return { "--pr", args.url } end,
  },
}

-- The pane reports app=difit with OSC 7501 while the viewer runs and clears it
-- on the way out. A killed difit can't clear it and Rex keeps idle records for
-- a while, so it counts only while the process that made it is still in front.
-- The process name can't be used instead: a pane started through a login shell
-- shows /usr/bin/login in front, not difit. Ordinary panes cost one call.
local function is_difit_pane(block_id)
  if block_id == nil then return false end
  local status = rex.block.call(TERMINAL, "program_status", { block_id = block_id })
  if type(status) ~= "table" or type(status.records) ~= "table" then return false end
  local owner
  for _, record in ipairs(status.records) do
    if type(record) == "table" and record.effective_app == "difit" then
      owner = record.owner
      if type(owner) ~= "table" then return true end
      break
    end
  end
  if owner == nil then return false end
  local info = rex.block.call(TERMINAL, "process", { block_id = block_id })
  local front = type(info) == "table" and info.foreground or nil
  return type(front) == "table" and front.pid == owner.pid
end

local function perform(ctx, action)
  local request = { action = action, origin = "key", timeout_ms = PERFORM_TIMEOUT_MS }
  if ctx.client_id ~= nil then request.client_id = ctx.client_id end
  local result = rex.client.perform(request)
  return result ~= nil
end

-- Returning false makes Rex send the key to the focused terminal, where the
-- difit pane reads it. Any error falls back to Rex's own action, so a bug here
-- can't take copy away from ordinary panes.
local function passthrough_key(action)
  return function(ctx)
    local checked, difit = pcall(is_difit_pane, ctx.block_id)
    if checked and difit then return false end
    if action == nil then return false end
    local ran, performed = pcall(perform, ctx, action)
    return ran and performed
  end
end

---@param opts table|nil
---@param _ctx table|nil Amber's plugin context; unused.
function M.setup(opts, _ctx)
  opts = type(opts) == "table" and opts or {}
  local merged = {}
  for key, value in pairs(opts) do
    merged[key] = value
  end
  local problem
  if type(opts.options_file) == "string" then
    local extra, err = read_options_file(opts.options_file)
    if extra ~= nil then
      for key, value in pairs(extra) do
        merged[key] = value
      end
    end
    -- Raising here would stop the rest of init.lua loading; the actions report it instead.
    if err ~= nil then problem = "couldn't load " .. opts.options_file .. ": " .. err end
  end
  local config = normalize(merged)
  config.problem = problem

  for _, spec in ipairs(ACTIONS) do
    rex.action{
      name = "difit_" .. spec.short,
      title = spec.title,
      description = spec.description,
      category = "difit",
      keywords = spec.keywords,
      args = spec.args,
      run = function(ctx, args)
        return open_review(config, ctx, spec.review_args(args or {}))
      end,
    }
  end

  for short, key in pairs(config.keys) do
    if type(short) == "string" and type(key) == "string" then
      rex.bind(key, "difit_" .. short)
    end
  end

  if config.passthrough then
    for _, entry in ipairs(PASSTHROUGH) do
      rex.bind(entry.key, passthrough_key(entry.action))
    end
  end
end

return M
