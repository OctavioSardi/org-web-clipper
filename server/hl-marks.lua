-- Org Web Clipper: turn highlight spans into org-reader inline highlights.
--
-- The extension sends each highlighted range as
--   <span data-hl="COLOR" data-hl-id="ID" data-note="NOTE">…</span>
-- (one span per text node; the receiver keeps only these spans). This filter
-- writes them as Org links that org-reader.el renders in colour:
--   [[hl:COLOR][text]][fn:: NOTE]
--
-- Rules (Org cannot nest links):
--   * spans of the same highlight that are adjacent (or separated only by
--     spaces) are merged; an emphasis element that holds nothing but one
--     highlight span is moved inside it, so "a /b/ c" stays one highlight;
--   * a highlight inside a link is dropped (the link wins, the text stays);
--   * a link inside a highlight splits it: [[hl:c][before]][[url][link]][[hl:c][after]];
--   * text Org cannot hold in a link description ("[[", "]]", a trailing "]")
--     stays plain; the highlight is still listed in the Highlights section.
-- The note goes on the last piece of a highlight only.

local COLORS = { yellow = true, orange = true, green = true, aqua = true,
                 blue = true, purple = true, red = true, pink = true }
local WRAPPERS = { Emph = true, Strong = true, Underline = true, Strikeout = true,
                   Superscript = true, Subscript = true, SmallCaps = true }
local emitted_ids = {}

local function hl_of(el)
  if el and el.t == 'Span' and el.attributes and el.attributes['hl'] then return el end
  return nil
end

local function same(a, b)
  return hl_of(a) and hl_of(b) and a.attributes['hl-id'] == b.attributes['hl-id']
end

-- Pass 1a: no highlight spans inside links.
local function strip_in_link(link)
  link.content = link.content:walk({
    Span = function(s) if hl_of(s) then return s.content end end,
  })
  return link
end

-- Pass 1b: lift wrappers and merge neighbours (bottom-up per inline list).
local function lift_merge(inlines)
  local lifted = pandoc.Inlines({})
  for _, el in ipairs(inlines) do
    if WRAPPERS[el.t] and #el.content == 1 and hl_of(el.content[1]) then
      local span = el.content[1]
      local inner = el:clone()
      inner.content = span.content
      local s = span:clone()
      s.content = pandoc.Inlines({ inner })
      lifted:insert(s)
    else
      lifted:insert(el)
    end
  end
  local out = pandoc.Inlines({})
  local i = 1
  while i <= #lifted do
    local el = lifted[i]
    if hl_of(el) then
      local s = el:clone()
      local j = i + 1
      while j <= #lifted do
        local k = j
        local gap = pandoc.Inlines({})
        while k <= #lifted and (lifted[k].t == 'Space' or lifted[k].t == 'SoftBreak') do
          gap:insert(lifted[k]); k = k + 1
        end
        if k <= #lifted and same(s, lifted[k]) then
          s.content:extend(gap)
          s.content:extend(lifted[k].content)
          local n = lifted[k].attributes['note']
          if n and n ~= '' and (s.attributes['note'] or '') == '' then s.attributes['note'] = n end
          j = k + 1
        else
          break
        end
      end
      out:insert(s)
      i = j
    else
      out:insert(el)
      i = i + 1
    end
  end
  return out
end

local function org_text(inlines)
  local doc = pandoc.Pandoc({ pandoc.Plain(inlines) })
  local s = pandoc.write(doc, 'org', { wrap_text = 'none' })
  s = s:gsub('%s+$', ''):gsub('^%s+', ''):gsub('\n', ' ')
  return s
end

local function clean_note(note)
  if not note or note == '' then return nil end
  note = note:gsub('[%[%]]', function(c) return c == '[' and '(' or ')' end)
  note = note:gsub('%s+', ' '):gsub('^ ', ''):gsub(' $', '')
  if note == '' then return nil end
  return note
end

local function hl_raw(color, inlines, note)
  local text = org_text(inlines)
  if text == '' or text:find('%[%[') or text:find('%]%]') or text:find('%]$') then
    return nil
  end
  local s = '[[hl:' .. color .. '][' .. text .. ']]'
  if note then s = s .. '[fn:: ' .. note .. ']' end
  return pandoc.RawInline('org', s)
end

-- Pass 2: spans -> raw Org.
local function render(span)
  if not hl_of(span) then return nil end
  local color = (span.attributes['hl'] or ''):lower()
  if not COLORS[color] then color = 'yellow' end
  local note = clean_note(span.attributes['note'])
  -- keep surrounding spaces outside the link
  local content = pandoc.Inlines(span.content)
  local lead, trail = pandoc.Inlines({}), pandoc.Inlines({})
  while #content > 0 and (content[1].t == 'Space' or content[1].t == 'SoftBreak') do
    lead:insert(content:remove(1))
  end
  while #content > 0 and (content[#content].t == 'Space' or content[#content].t == 'SoftBreak') do
    trail:insert(1, content:remove(#content))
  end
  -- split around top-level links; nested links: give up on the highlight
  local nested = false
  for _, el in ipairs(content) do
    if el.t ~= 'Link' then
      pandoc.walk_inline(el, { Link = function() nested = true end })
    end
  end
  if nested then return lead .. content .. trail end
  local pieces, run = {}, pandoc.Inlines({})
  for _, el in ipairs(content) do
    if el.t == 'Link' then
      if #run > 0 then table.insert(pieces, { 'hl', run }); run = pandoc.Inlines({}) end
      table.insert(pieces, { 'raw', pandoc.Inlines({ el }) })
    else
      run:insert(el)
    end
  end
  if #run > 0 then table.insert(pieces, { 'hl', run }) end
  local last_hl = 0
  for idx, p in ipairs(pieces) do if p[1] == 'hl' then last_hl = idx end end
  local out = pandoc.Inlines({})
  out:extend(lead)
  for idx, p in ipairs(pieces) do
    if p[1] == 'hl' then
      -- spaces at the edges of a run stay outside the link
      local r = p[2]
      local pre, post = pandoc.Inlines({}), pandoc.Inlines({})
      while #r > 0 and r[1].t == 'Space' do pre:insert(r:remove(1)) end
      while #r > 0 and r[#r].t == 'Space' do post:insert(1, r:remove(#r)) end
      out:extend(pre)
      local raw = #r > 0 and hl_raw(color, r, idx == last_hl and note or nil) or nil
      if raw then
        local hid = span.attributes['hl-id']
        if hid and hid ~= '' then emitted_ids[hid] = true end
        out:insert(raw)
      else
        out:extend(r)
      end
      out:extend(post)
    else
      out:extend(p[2])
    end
  end
  out:extend(trail)
  return out
end

local function write_emitted_ids(_)
  local out_path = os.getenv('ORG_CLIPPER_HL_IDS_OUT')
  if not out_path or out_path == '' then return nil end
  local f = io.open(out_path, 'w')
  if not f then return nil end
  for id, _ in pairs(emitted_ids) do
    f:write(id .. '\n')
  end
  f:close()
  return nil
end

return {
  { Link = strip_in_link },
  { Inlines = lift_merge },
  { Span = render },
  { Pandoc = write_emitted_ids },
}
