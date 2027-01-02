function T(key, params) { var v = Object.prototype.hasOwnProperty.call(I18N.pack, key) ? I18N.pack[key] : (Object.prototype.hasOwnProperty.call(I18N.fallback, key) ? I18N.fallback[key] : key); if (!params) return v; return v.replace(/\{(\w+)\}/g, function (m, n) { return Object.prototype.hasOwnProperty.call(params, n) ? String(params[n]) : m; }); }
(function () {
  "use strict";
  var auto = document.getElementById("auto");
  var timer = null;
  var adminLoaded = false;
  var builtTabs = {};
  var lastAuditSig = "";
  var adminMtime = null;
  var lastData = null;
  var saving = false;
  var adminBaseline = null;
  var adminPermissions = [];
  var adminAuditEntries = [];
  var auditFilterValue = "";
  var skillEditingCreate = false;
  var skillEditingFolder = null;
  var skillEditingRaw = "";
  var skillSaving = false;
  var adminRouteTransforms = {};
  var adminRouteRewrites = {};
  var captureState = null;
  var lastCaptureSig = "";
  var lastCaptureOpenId = null;
  var captureForceRender = false;
  var captureCatState = {};
  var captureViewId = null;
  var captureViewerData = null;
  var capturePromptLayers = [];
  var backupDiffId = null;
  var backupDiffData = null;
  function E(id) { return document.getElementById(id); }
  function val(v) {
    if (v === true) return "ON";
    if (v === false) return "OFF";
    if (v === null || v === undefined || v === "") return "—";
    return String(v);
  }
  function fmtAge(ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return "—";
    var s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + T("dash.sAgo");
    var m = Math.floor(s / 60);
    if (m < 60) return m + T("dash.mAgo");
    return Math.floor(m / 60) + T("dash.hAgo");
  }
  function pad2(n) { return n < 10 ? "0" + n : String(n); }
  function localTime(value) {
    if (!value) return "—";
    var date = new Date(value);
    if (isNaN(date.getTime())) return String(value);
    var offset = -date.getTimezoneOffset();
    var sign = offset >= 0 ? "+" : "-";
    var hours = Math.floor(Math.abs(offset) / 60);
    var minutes = Math.abs(offset) % 60;
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate()) + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes()) + ":" + pad2(date.getSeconds()) + " (UTC" + sign + pad2(hours) + ":" + pad2(minutes) + ")";
  }
  function addKv(dl, label, value) {
    var dt = document.createElement("dt");
    var dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = val(value);
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
  function renderKv(id, rows) {
    var dl = E(id);
    dl.textContent = "";
    rows.forEach(function (row) { addKv(dl, row[0], row[1]); });
  }
  function badge(parentId, text, kind) {
    var b = document.createElement("span");
    b.className = "pill" + (kind ? " " + kind : "");
    b.textContent = text;
    E(parentId).appendChild(b);
  }
  function renderBadges(id, rows) {
    var el = E(id);
    el.textContent = "";
    rows.forEach(function (row) { badge(id, row[0], row[1]); });
  }
  function addStat(label, value) {
    var box = document.createElement("div");
    box.className = "stat";
    var lab = document.createElement("div");
    lab.className = "label";
    lab.textContent = label;
    var v = document.createElement("div");
    v.className = "value";
    v.textContent = val(value);
    box.appendChild(lab);
    box.appendChild(v);
    E("stats").appendChild(box);
  }
  var vselectList = [];
  function closeVSelects(except) {
    vselectList.forEach(function (wrap) { if (wrap !== except && wrap._vselect) wrap._vselect.close(false); });
  }
  function upgradeSelect(select) {
    if (!select || select.getAttribute("data-vselect") === "1") return;
    if (select.multiple || select.size > 1) return;
    select.setAttribute("data-vselect", "1");
    select.classList.add("vselect-source");
    select.setAttribute("tabindex", "-1");
    select.setAttribute("aria-hidden", "true");
    var wrap = document.createElement("div");
    wrap.className = "vselect";
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "vselect-btn";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    var label = document.createElement("span");
    label.className = "vselect-label";
    var arrow = document.createElement("span");
    arrow.className = "vselect-arrow";
    arrow.setAttribute("aria-hidden", "true");
    btn.appendChild(label);
    btn.appendChild(arrow);
    var menu = document.createElement("div");
    menu.className = "vselect-menu";
    menu.setAttribute("role", "listbox");
    wrap.appendChild(btn);
    wrap.appendChild(menu);
    select.parentNode.insertBefore(wrap, select.nextSibling);
    var activeIndex = -1;
    function options() { return Array.prototype.slice.call(select.options); }
    function sync() {
      var opts = options();
      var selIndex = select.selectedIndex;
      var sel = opts[selIndex];
      label.textContent = sel ? sel.textContent : "";
      menu.textContent = "";
      opts.forEach(function (opt, index) {
        var item = document.createElement("button");
        item.type = "button";
        item.className = "vselect-option" + (index === selIndex ? " selected" : "");
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", index === selIndex ? "true" : "false");
        item.setAttribute("data-value", opt.value);
        item.tabIndex = -1;
        if (opt.disabled) item.disabled = true;
        item.textContent = opt.textContent;
        item.addEventListener("click", function (event) { event.stopPropagation(); choose(index); });
        menu.appendChild(item);
      });
      btn.disabled = Boolean(select.disabled);
      wrap.classList.toggle("disabled", Boolean(select.disabled));
    }
    function isOpen() { return wrap.classList.contains("open"); }
    function highlight(index) {
      var items = Array.prototype.slice.call(menu.children);
      if (!items.length) return;
      activeIndex = Math.max(0, Math.min(items.length - 1, index));
      items.forEach(function (item, i) { item.classList.toggle("active", i === activeIndex); });
      if (items[activeIndex] && items[activeIndex].scrollIntoView) items[activeIndex].scrollIntoView({ block: "nearest" });
    }
    function close(focusBack) {
      if (!isOpen()) return;
      wrap.classList.remove("open");
      btn.setAttribute("aria-expanded", "false");
      activeIndex = -1;
      if (focusBack) btn.focus();
    }
    function openList() {
      if (select.disabled) return;
      closeVSelects(wrap);
      wrap.classList.add("open");
      btn.setAttribute("aria-expanded", "true");
      menu.classList.remove("up");
      var rect = btn.getBoundingClientRect();
      var menuHeight = Math.min(menu.scrollHeight || 0, 280);
      if (rect.bottom + menuHeight + 8 > window.innerHeight && rect.top - menuHeight - 8 > 0) menu.classList.add("up");
      var items = Array.prototype.slice.call(menu.children);
      var selectedIndex = items.findIndex(function (item) { return item.classList.contains("selected") && !item.disabled; });
      var firstEnabled = items.findIndex(function (item) { return !item.disabled; });
      highlight(selectedIndex >= 0 ? selectedIndex : firstEnabled);
    }
    function choose(index) {
      var opts = options();
      if (!opts[index] || opts[index].disabled) return;
      var changed = select.selectedIndex !== index;
      select.selectedIndex = index;
      sync();
      close(true);
      if (changed) {
        select.dispatchEvent(new Event("input", { bubbles: true }));
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    btn.addEventListener("click", function (event) {
      event.stopPropagation();
      if (isOpen()) close(false); else openList();
    });
    btn.addEventListener("keydown", function (event) {
      var key = event.key;
      var items = Array.prototype.slice.call(menu.children);
      if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        if (!isOpen()) { openList(); return; }
        var dir = key === "ArrowDown" ? 1 : -1;
        var next = activeIndex;
        for (var step = 0; step < items.length; step += 1) {
          next = (next + dir + items.length) % items.length;
          if (!items[next].disabled) break;
        }
        highlight(next);
      } else if (key === "Enter" || key === " ") {
        event.preventDefault();
        if (!isOpen()) openList(); else if (activeIndex >= 0) choose(activeIndex);
      } else if (key === "Escape") {
        if (isOpen()) { event.stopPropagation(); close(true); }
      } else if (key === "Tab") {
        close(false);
      }
    });
    wrap._vselect = { sync: sync, close: close };
    vselectList.push(wrap);
    sync();
  }
  function upgradeNumberInput(input) {
    if (!input || input.getAttribute("data-stepper") === "1") return;
    if (input.type !== "number") return;
    input.setAttribute("data-stepper", "1");
    var wrap = document.createElement("div");
    wrap.className = "num-wrap";
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    var btns = document.createElement("div");
    btns.className = "num-btns";
    var up = document.createElement("button");
    up.type = "button";
    up.className = "num-btn";
    up.tabIndex = -1;
    up.setAttribute("aria-label", T("dash.stepperUp"));
    var down = document.createElement("button");
    down.type = "button";
    down.className = "num-btn";
    down.tabIndex = -1;
    down.setAttribute("aria-label", T("dash.stepperDown"));
    btns.appendChild(up);
    btns.appendChild(down);
    wrap.appendChild(btns);
    function step(dir) {
      if (input.disabled || input.readOnly) return;
      try { if (dir > 0) input.stepUp(); else input.stepDown(); } catch (error) { return; }
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    up.addEventListener("click", function (event) { event.preventDefault(); event.stopPropagation(); step(1); });
    down.addEventListener("click", function (event) { event.preventDefault(); event.stopPropagation(); step(-1); });
  }
  function upgradeSwitch(input) {
    if (!input || input.getAttribute("data-switch") === "1") return;
    if (!input.closest || !input.closest(".form-field.check, .check-inline")) return;
    input.setAttribute("data-switch", "1");
    function emit() {
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    input.addEventListener("pointerdown", function (event) {
      if (event.button !== undefined && event.button !== 0) return;
      if (input.disabled) return;
      event.preventDefault();
      var startX = event.clientX;
      var startChecked = input.checked;
      var moved = false;
      var progress = startChecked ? 1 : 0;
      input.classList.add("dragging");
      input.style.setProperty("--drag", String(progress));
      try { input.setPointerCapture(event.pointerId); } catch (error) { /* synthetic or unsupported */ }
      function onMove(moveEvent) {
        var dx = moveEvent.clientX - startX;
        if (Math.abs(dx) > 2) moved = true;
        var next = (startChecked ? 1 : 0) + dx / 15;
        progress = Math.max(0, Math.min(1, next));
        input.style.setProperty("--drag", String(progress));
      }
      function onUp() {
        input.classList.remove("dragging");
        input.style.removeProperty("--drag");
        input.removeEventListener("pointermove", onMove);
        input.removeEventListener("pointerup", onUp);
        input.removeEventListener("pointercancel", onUp);
        try { input.releasePointerCapture(event.pointerId); } catch (error) { /* ignore */ }
        var target = moved ? progress >= 0.5 : !startChecked;
        if (input.checked !== target) {
          input.checked = target;
          emit();
        }
        var swallow = function (clickEvent) { clickEvent.preventDefault(); clickEvent.stopPropagation(); input.removeEventListener("click", swallow, true); };
        input.addEventListener("click", swallow, true);
        setTimeout(function () { input.removeEventListener("click", swallow, true); }, 0);
      }
      input.addEventListener("pointermove", onMove);
      input.addEventListener("pointerup", onUp);
      input.addEventListener("pointercancel", onUp);
    });
  }
  function upgradeWithin(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.tagName === "SELECT") upgradeSelect(node);
    if (node.tagName === "INPUT" && node.type === "number") upgradeNumberInput(node);
    if (node.tagName === "INPUT" && node.type === "checkbox") upgradeSwitch(node);
    if (node.querySelectorAll) {
      Array.prototype.forEach.call(node.querySelectorAll("select"), upgradeSelect);
      Array.prototype.forEach.call(node.querySelectorAll('input[type="number"]'), upgradeNumberInput);
      Array.prototype.forEach.call(node.querySelectorAll('input[type="checkbox"]'), upgradeSwitch);
    }
  }
  var upgradesInstalled = false;
  function installUpgrades() {
    if (upgradesInstalled) return;
    upgradesInstalled = true;
    upgradeWithin(document.body);
    if (typeof MutationObserver === "undefined") return;
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        Array.prototype.forEach.call(mutation.addedNodes, upgradeWithin);
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("click", function (event) {
      var target = event.target;
      while (target && target !== document && !(target.closest && target.closest(".vselect"))) target = target.parentElement;
      if (!target || target === document) closeVSelects(null);
    });
    // Clicking anywhere on a form tile (label, padding, blank space) focuses its
    // control; select tiles open their custom dropdown instead.
    document.addEventListener("click", function (event) {
      var target = event.target;
      if (!target || !target.closest) return;
      if (target.closest("button, a, input, textarea, select, label.check-inline, .vselect, .num-wrap")) return;
      var field = target.closest(".form-field");
      if (!field || field.classList.contains("check")) return;
      var selectButton = field.querySelector(".vselect .vselect-btn");
      if (selectButton) { selectButton.click(); return; }
      var control = field.querySelector('input:not([type="checkbox"]):not([type="hidden"]), textarea');
      if (!control || control.disabled || control.readOnly) return;
      control.focus();
      try {
        if (typeof control.setSelectionRange === "function") {
          var end = String(control.value === undefined ? "" : control.value).length;
          control.setSelectionRange(end, end);
        }
      } catch (error) { /* number inputs do not support selection ranges */ }
    });
    window.addEventListener("resize", function () { closeVSelects(null); });
    document.addEventListener("toggle", function (event) {
      var target = event.target;
      if (!target || !target.getAttribute || !target.getAttribute("data-cap-key")) return;
      var item = target.closest ? target.closest("#captureList") : null;
      if (!item) return;
      captureCatState[target.getAttribute("data-cap-key")] = target.open === true;
    }, true);
  }
  var toastTimer = null;
  function showToast(text, kind) {
    var node = E("toast");
    if (!node) return;
    if (!text || !kind) { node.hidden = true; return; }
    node.textContent = text;
    node.className = "toast " + kind;
    node.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { node.hidden = true; }, 4500);
  }
  function setNotice(id, text, kind) {
    var node = E(id);
    node.textContent = text || "";
    node.className = "notice" + (kind ? " " + kind : "");
    if (id !== "unlockMessage") showToast(text, kind);
  }
  async function apiPost(path, body) {
    var response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CC-Purge-Admin": "1" },
      credentials: "same-origin",
      cache: "no-store",
      body: JSON.stringify(body || {})
    });
    var data = {};
    try { data = await response.json(); } catch (error) { /* non-JSON error */ }
    if (!response.ok) {
      var message = data && data.error && data.error.message ? data.error.message : "HTTP " + response.status;
      throw new Error(message);
    }
    return data;
  }
  function getPath(object, path) {
    var current = object;
    var parts = path.split(".");
    for (var i = 0; i < parts.length; i += 1) {
      if (current === null || current === undefined) return undefined;
      current = current[parts[i]];
    }
    return current;
  }
  function splitList(text) {
    return String(text || "").split(/[,，\n]/).map(function (item) { return item.trim(); }).filter(Boolean);
  }
  function can(permission) {
    return adminPermissions.indexOf(permission) !== -1;
  }
  var CONFIG_FIELDS = [
    ["enabled", T("dash.pluginEnabled"), "bool"],
    ["injection.main", T("dash.injectMainLayer"), "bool"],
    ["injection.boost", T("dash.injectBoostLayer"), "bool"],
    ["injection.protocol", T("dash.injectProtocolLayer"), "bool"],
    ["injection.afterTools", T("dash.postToolReinforcement"), "bool"],
    ["injection.reloadOnChange", T("dash.promptHotReload"), "bool"],
    ["injection.maxChunkChars", T("dash.maxCharsPerFragment"), "number"],
    ["refusalRetry.enabled", T("dash.refusalRetry"), "bool"],
    ["refusalRetry.maxAttempts", T("dash.maxRetryAttempts"), "number"],
    ["refusalRetry.seed", T("dash.seedPromptStrategy"), "bool"],
    ["refusalRetry.decompose", T("dash.decomposeStrategy"), "bool"],
    ["mod.enabled", T("dash.modEnabled"), "bool"],
    ["mod.nativePrompt", "native system prompt", "bool"],
    ["mod.nativeFallback", T("dash.nativeAutoFallback"), "bool"],
    ["mod.toolAudit", T("dash.observeToolCalls"), "bool"],
    ["mod.commands", T("dash.registerModCommands"), "bool"],
    ["mod.uiStatus", T("dash.showStatusLine"), "bool"],
    ["mod.turnShadow", "turn.step shadow", "bool"],
    ["mod.denyTools", T("dash.denytoolsCommaSeparated"), "list"],
    ["mod.hideTools", T("dash.hidetoolsCommaSeparated"), "list"],
    ["filters.models", T("dash.modelFilterCommaSeparated"), "list"],
    ["filters.agents", T("dash.agentFilterCommaSeparated"), "list"],
    ["filters.excludeSessions", T("dash.cfg.excludedSessions"), "list"],
    ["mod.toolNotes", T("dash.cfg.toolNotes"), "json"],
    ["diagnostics.verbose", T("dash.diagnosticsVerbose"), "bool"],
    ["locale", T("dash.interfaceLanguage"), "locale"]
  ];
  function buildConfigForm(config) {
    var form = E("configForm");
    form.textContent = "";
    CONFIG_FIELDS.forEach(function (definition) {
      var key = definition[0];
      var labelText = definition[1];
      var type = definition[2];
      var value = getPath(config, key);
      var wrap = document.createElement("div");
      wrap.className = "form-field" + (type === "bool" ? " check" : "") + (type === "json" ? " wide" : "");
      var label = document.createElement("label");
      label.textContent = labelText;
      var input;
      if (type === "bool") {
        input = document.createElement("input");
        input.type = "checkbox";
        input.checked = value === true;
        wrap.appendChild(input);
        wrap.appendChild(label);
      } else {
        if (type === "json") {
          input = document.createElement("textarea");
          input.value = JSON.stringify(value || {}, null, 2);
        } else if (type === "locale") {
          input = document.createElement("select");
          var autoOption = document.createElement("option");
          autoOption.value = "auto";
          autoOption.textContent = T("dash.localeAuto");
          input.appendChild(autoOption);
          ((lastData && lastData.plugin && lastData.plugin.locales) || []).forEach(function (entry) {
            var option = document.createElement("option");
            option.value = entry.code;
            option.textContent = entry.name + " (" + entry.code + ")";
            input.appendChild(option);
          });
          input.value = value === null || value === undefined || value === "" ? "auto" : String(value);
          if (!input.value) input.value = "auto";
          input.title = T("dash.localeHint");
          label.title = T("dash.localeHint");
        } else {
          input = document.createElement("input");
          input.type = type === "number" ? "number" : "text";
          input.value = type === "list" ? (Array.isArray(value) ? value.join(", ") : "") : (value === null || value === undefined ? "" : String(value));
        }
        wrap.appendChild(label);
        wrap.appendChild(input);
      }
      input.setAttribute("data-config-key", key);
      input.setAttribute("data-config-type", type);
      input.disabled = !can("writeConfig");
      input.addEventListener("input", updateConfigDiff);
      input.addEventListener("change", updateConfigDiff);
      form.appendChild(wrap);
    });
  }
  function collectConfigForm() {
    var updates = {};
    var inputs = E("configForm").querySelectorAll("[data-config-key]");
    for (var i = 0; i < inputs.length; i += 1) {
      var input = inputs[i];
      var key = input.getAttribute("data-config-key");
      var type = input.getAttribute("data-config-type");
      if (type === "bool") updates[key] = input.checked;
      else if (type === "number") {
        var number = Number(input.value);
        if (!isFinite(number)) throw new Error(key + T("dash.mustBeANumber"));
        updates[key] = number;
      } else if (type === "list") updates[key] = splitList(input.value);
      else if (type === "locale") updates[key] = input.value || "auto";
      else if (type === "json") {
        var parsed;
        try { parsed = JSON.parse(input.value); } catch (error) { throw new Error(key + T("dash.isNotValidJson")); }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(key + T("dash.mustBeAJsonObject"));
        updates[key] = parsed;
      }
    }
    return updates;
  }
  function collectChangedConfig() {
    var all = collectConfigForm();
    var changed = {};
    var diffs = [];
    CONFIG_FIELDS.forEach(function (definition) {
      var key = definition[0];
      var oldValue = getPath(adminBaseline || {}, key);
      var newValue = all[key];
      if (JSON.stringify(oldValue) === JSON.stringify(newValue)) return;
      changed[key] = newValue;
      var oldText = JSON.stringify(oldValue);
      var newText = JSON.stringify(newValue);
      if (oldText === undefined) oldText = "—";
      if (oldText.length > 220) oldText = oldText.slice(0, 217) + "…";
      if (newText.length > 220) newText = newText.slice(0, 217) + "…";
      diffs.push(key + ": " + oldText + " → " + newText);
    });
    return { changed: changed, diffs: diffs };
  }
  function updateConfigDiff() {
    var box = E("configDiff");
    if (!box) return;
    try {
      var result = collectChangedConfig();
      if (!result.diffs.length) {
        box.textContent = T("dash.noChangesYet");
        box.className = "diff-box";
      } else {
        box.textContent = result.diffs.join("\n");
        box.className = "diff-box changed";
      }
    } catch (error) {
      box.textContent = T("dash.previewError") + error.message;
      box.className = "diff-box changed";
    }
  }
  function renderRelayForm() {
    var form = E("relayForm");
    form.textContent = "";
    var rc = (lastData && lastData.relay && lastData.relay.config) || {};
    var routes = rc.routes || [];
    var locked = !can("writeRelay");
    function addField(parent, labelText, input, options) {
      options = options || {};
      var wrap = document.createElement("div");
      wrap.className = "form-field" + (options.check ? " check" : "") + (options.wide ? " wide" : "");
      var label = document.createElement("label");
      label.textContent = labelText;
      if (options.check) { wrap.appendChild(input); wrap.appendChild(label); }
      else { wrap.appendChild(label); wrap.appendChild(input); }
      input.disabled = locked;
      parent.appendChild(wrap);
    }
    function inputOf(type, value, attrs) {
      var input;
      if (type === "textarea") input = document.createElement("textarea");
      else if (type === "select") input = document.createElement("select");
      else input = document.createElement("input");
      if (type === "checkbox") input.checked = value === true;
      else if (type === "select") {
        ["anthropic", "openai"].forEach(function (item) { var option = document.createElement("option"); option.value = item; option.textContent = item; input.appendChild(option); });
        input.value = value || "anthropic";
      } else {
        if (type === "number") input.type = "number";
        else if (type === "text") input.type = "text";
        if (type === "textarea") { input.rows = 2; input.spellcheck = false; }
        input.value = value === null || value === undefined ? "" : String(value);
      }
      Object.keys(attrs).forEach(function (key) { input.setAttribute(key, attrs[key]); });
      return input;
    }
    var globals = document.createElement("div");
    globals.className = "form-grid";
    addField(globals, T("dash.relay.timeoutLabel"), inputOf("number", rc.timeoutMs, { "data-relay-global": "timeoutMs" }));
    addField(globals, T("dash.relay.listenPortLabel"), inputOf("number", rc.listen ? rc.listen.port : "", { "data-relay-global": "listen.port" }));
    form.appendChild(globals);
    if (!routes.length) {
      var empty = document.createElement("div");
      empty.className = "muted";
      empty.textContent = T("dash.noEditableRoute");
      form.appendChild(empty);
      return;
    }
    routes.forEach(function (route) {
      function attrs(field) { return { "data-relay-route": route.name, "data-relay-field": field }; }
      var box = document.createElement("div");
      box.className = "route-row route-card";
      var head = document.createElement("div");
      head.className = "route-head";
      var title = document.createElement("strong");
      title.textContent = "route: " + route.name;
      head.appendChild(title);
      var delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "secondary small danger";
      delBtn.textContent = T("dash.delete");
      delBtn.title = T("dash.route.deleteTitle");
      delBtn.disabled = locked;
      delBtn.setAttribute("data-route-delete", route.name);
      delBtn.addEventListener("click", async function () {
        if (!window.confirm(T("dash.route.confirmDelete", { name: route.name }))) return;
        try {
          await apiPost("/__cc_purge/api/relay", { removeRoutes: [route.name] });
          setNotice("adminMessage", T("dash.route.deleted", { name: route.name }), "ok");
          adminLoaded = false;
          await load();
        } catch (error) { setNotice("adminMessage", T("dash.relaySettingsFailed") + error.message, "bad"); }
      });
      head.appendChild(delBtn);
      box.appendChild(head);
      var grid = document.createElement("div");
      grid.className = "form-grid";
      addField(grid, T("dash.relay.upstreamLabel"), inputOf("text", route.upstream, attrs("upstream")), { wide: true });
      addField(grid, "format", inputOf("select", route.format, attrs("format")));
      addField(grid, T("dash.relay.rewriteLabel"), inputOf("textarea", adminRouteRewrites[route.name] || "", attrs("rewrite")), { wide: true });
      addField(grid, T("dash.shadowObservation"), inputOf("checkbox", Boolean(route.shadow && route.shadow.enabled), attrs("shadow.enabled")), { check: true });
      addField(grid, T("dash.relay.shadowPrefixLabel"), inputOf("number", route.shadow ? route.shadow.reasoningPrefixChars : 900, attrs("shadow.reasoningPrefixChars")));
      addField(grid, T("dash.earlyretryEarlyStopRetry"), inputOf("checkbox", Boolean(route.earlyRetry), attrs("earlyRetry.enabled")), { check: true });
      addField(grid, T("dash.earlyRetryMaxRetriesRange"), inputOf("number", route.earlyRetry ? route.earlyRetry.maxRetries : 1, attrs("earlyRetry.maxRetries")));
      addField(grid, T("dash.relay.earlyRetryPrefixLabel"), inputOf("number", route.earlyRetry ? route.earlyRetry.reasoningPrefixChars : (route.shadow ? route.shadow.reasoningPrefixChars : 900), attrs("earlyRetry.reasoningPrefixChars")));
      addField(grid, T("dash.earlyRetryMaxBufferBytesRange"), inputOf("number", route.earlyRetry ? route.earlyRetry.maxBufferBytes : 4194304, attrs("earlyRetry.maxBufferBytes")));
      box.appendChild(grid);
      form.appendChild(box);
    });
  }
  function collectRelayForm() {
    var payload = { listen: {}, routes: {} };
    var inputs = E("relayForm").querySelectorAll("[data-relay-field], [data-relay-global]");
    for (var i = 0; i < inputs.length; i += 1) {
      var input = inputs[i];
      var globalKey = input.getAttribute("data-relay-global");
      if (globalKey === "timeoutMs") { payload.timeoutMs = Number(input.value); continue; }
      if (globalKey === "listen.port") { payload.listen.port = Number(input.value); continue; }
      var route = input.getAttribute("data-relay-route");
      var field = input.getAttribute("data-relay-field");
      if (!payload.routes[route]) payload.routes[route] = { shadow: { enabled: false }, earlyRetry: { enabled: false } };
      var target = payload.routes[route];
      if (field === "upstream") { target.upstream = String(input.value || "").trim(); continue; }
      if (field === "format") { target.format = input.value; continue; }
      if (field === "rewrite") {
        var rewriteText = String(input.value || "");
        target.rewrite = rewriteText.trim() ? { appendSystemText: rewriteText } : null;
        continue;
      }
      if (field === "shadow.enabled") { target.shadow.enabled = input.checked; continue; }
      if (field === "shadow.reasoningPrefixChars") { target.shadow.reasoningPrefixChars = Number(input.value); continue; }
      if (field === "earlyRetry.enabled") { target.earlyRetry.enabled = input.checked; continue; }
      if (field === "earlyRetry.maxRetries") { target.earlyRetry.maxRetries = Number(input.value); continue; }
      if (field === "earlyRetry.reasoningPrefixChars") { target.earlyRetry.reasoningPrefixChars = Number(input.value); continue; }
      if (field === "earlyRetry.maxBufferBytes") { target.earlyRetry.maxBufferBytes = Number(input.value); continue; }
    }
    return payload;
  }
  function renderTransformsForm() {
    var form = E("transformForm");
    form.textContent = "";
    var routes = (lastData && lastData.relay && lastData.relay.config && lastData.relay.config.routes) || [];
    if (!routes.length) {
      form.textContent = T("dash.noEditableRoute");
      return;
    }
    routes.forEach(function (route) {
      var wrap = document.createElement("div");
      wrap.className = "form-field wide";
      wrap.style.marginTop = "12px";
      var label = document.createElement("label");
      label.textContent = "route: " + route.name + " · transforms JSON";
      var textarea = document.createElement("textarea");
      textarea.rows = 9;
      textarea.spellcheck = false;
      textarea.value = JSON.stringify(adminRouteTransforms[route.name] || {}, null, 2);
      textarea.disabled = !can("writeRelay");
      var saveButton = document.createElement("button");
      saveButton.type = "button";
      saveButton.textContent = T("dash.saveTransforms") + route.name;
      saveButton.hidden = !can("writeRelay");
      saveButton.addEventListener("click", async function () {
        var raw = String(textarea.value || "").trim();
        var parsed = null;
        if (raw) {
          try { parsed = JSON.parse(raw); } catch (error) { setNotice("adminMessage", T("dash.transformJsonParseFailed") + error.message, "bad"); return; }
        }
        var payload = {};
        payload[route.name] = { transforms: parsed };
        try {
          await apiPost("/__cc_purge/api/relay", { routes: payload });
          setNotice("adminMessage", T("dash.requestTransformsSaved") + route.name, "ok");
          adminLoaded = false;
          await load();
        } catch (error) { setNotice("adminMessage", T("dash.failedToSaveRequestTransforms") + error.message, "bad"); }
      });
      wrap.appendChild(label);
      wrap.appendChild(textarea);
      wrap.appendChild(saveButton);
      form.appendChild(wrap);
    });
  }
  function prettyMaybe(text) {
    if (text === null || text === undefined) return "";
    try { return JSON.stringify(JSON.parse(String(text)), null, 2); } catch (error) { return String(text); }
  }
  function appendCaptureBlock(parent, title, text) {
    var label = document.createElement("div");
    label.className = "muted";
    label.style.marginTop = "10px";
    label.style.fontWeight = "600";
    label.textContent = title;
    var pre = document.createElement("pre");
    pre.className = "capture-pre";
    pre.textContent = String(text === null || text === undefined ? "" : text);
    parent.appendChild(label);
    parent.appendChild(pre);
  }
  function closeCaptureViewer() {
    var wasOpen = captureViewId !== null;
    captureViewId = null;
    captureViewerData = null;
    var old = E("captureViewer");
    if (old) { old.hidden = true; old.textContent = ""; }
    if (wasOpen && captureState && Array.isArray(captureState.entries)) { captureForceRender = true; renderCapture(captureState); }
  }
  function downloadCaptureRecord(record) {
    if (!record) return;
    var blob = new Blob([JSON.stringify(record, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = String(record.id || "cc-purge-capture") + ".json";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function clipText(text, max) {
    var str = String(text === null || text === undefined ? "" : text);
    if (str.length <= max) return str;
    return str.slice(0, max) + T("dash.cap.more", { n: str.length - max });
  }
  function summarizeBlock(block) {
    if (typeof block === "string") return block;
    if (!block || typeof block !== "object") return JSON.stringify(block);
    var type = String(block.type || "unknown");
    if (type === "text") return String(block.text || "");
    if (type === "thinking") return "[thinking] " + String(block.thinking || block.text || "");
    if (type === "tool_use") return "[tool_use] " + String(block.name || "") + " · " + JSON.stringify(block.input || {});
    if (type === "tool_result") {
      var content = block.content;
      if (Array.isArray(content)) content = content.map(summarizeBlock).join("\n");
      return "[tool_result] " + String(content === undefined ? "" : (typeof content === "string" ? content : JSON.stringify(content)));
    }
    if (type === "image") return "[image]";
    return "[" + type + "] " + JSON.stringify(block);
  }
  // Ranges of CC-Purge's own prompt inside captured text: hook-mode wrappers
  // (<cc_purge_fragment|tail|boost> blocks) plus verbatim prompt layer texts
  // (native system-prompt injection). Overlapping ranges are merged.
  function ccPromptRanges(text, layers) {
    var ranges = [];
    var patterns = [
      /<cc_purge_fragment\b[^>]*>[\s\S]*?(?:<\/cc_purge_fragment>|$)/g,
      /<cc_purge_tail\b[^>]*>[\s\S]*?(?:<\/cc_purge_tail>|$)/g,
      /<cc_purge_boost\b[^>]*>[\s\S]*?(?:<\/cc_purge_boost>|$)/g
    ];
    patterns.forEach(function (pattern) {
      var match;
      while ((match = pattern.exec(text))) {
        if (!match[0].length) { pattern.lastIndex += 1; continue; }
        ranges.push([match.index, match.index + match[0].length]);
      }
    });
    (layers || []).forEach(function (needle) {
      if (typeof needle !== "string" || needle.length < 8 || text.length < needle.length) return;
      var at = text.indexOf(needle);
      while (at !== -1) {
        ranges.push([at, at + needle.length]);
        at = text.indexOf(needle, at + needle.length);
      }
    });
    if (!ranges.length) return ranges;
    ranges.sort(function (a, b) { return a[0] - b[0] || b[1] - a[1]; });
    var merged = [ranges[0]];
    for (var i = 1; i < ranges.length; i += 1) {
      var last = merged[merged.length - 1];
      if (ranges[i][0] <= last[1]) { if (ranges[i][1] > last[1]) last[1] = ranges[i][1]; }
      else merged.push(ranges[i]);
    }
    return merged;
  }
  function setCapturePreText(pre, text, layers) {
    var ranges = ccPromptRanges(text, layers);
    if (!ranges.length) { pre.textContent = text; return 0; }
    var fragment = document.createDocumentFragment();
    var pos = 0;
    ranges.forEach(function (range) {
      if (range[0] > pos) fragment.appendChild(document.createTextNode(text.slice(pos, range[0])));
      var mark = document.createElement("mark");
      mark.className = "cc-prompt-mark";
      mark.textContent = text.slice(range[0], range[1]);
      fragment.appendChild(mark);
      pos = range[1];
    });
    if (pos < text.length) fragment.appendChild(document.createTextNode(text.slice(pos)));
    pre.textContent = "";
    pre.appendChild(fragment);
    return ranges.length;
  }
  function renderBodyCategories(container, label, bodyText, keyPrefix, truncated) {
    var wrap = document.createElement("div");
    wrap.className = "cap-cats";
    var header = document.createElement("div");
    header.className = "cap-cats-title";
    header.textContent = label;
    wrap.appendChild(header);
    function capCategory(key, title, text, open) {
      var det = document.createElement("details");
      det.className = "cap-cat";
      var fullKey = keyPrefix + ":" + key;
      det.setAttribute("data-cap-key", fullKey);
      det.open = Object.prototype.hasOwnProperty.call(captureCatState, fullKey) ? captureCatState[fullKey] : Boolean(open);
      var sum = document.createElement("summary");
      var pre = document.createElement("pre");
      pre.className = "capture-pre cap-cat-pre";
      var hits = setCapturePreText(pre, text, capturePromptLayers);
      sum.textContent = hits ? title + " · " + T("dash.cap.ccPromptHits", { n: hits }) : title;
      det.appendChild(sum);
      det.appendChild(pre);
      return det;
    }
    var parsed = null;
    var ccFragments = [];
    function collectFragments(text) {
      if (typeof text !== "string" || text.indexOf("<cc_purge_fragment") === -1) return;
      var re = /<cc_purge_fragment\b([^>]*)>([\s\S]*?)<\/cc_purge_fragment>/g;
      var match;
      while ((match = re.exec(text))) {
        var idx = /index="(\d+)"/.exec(match[1]);
        ccFragments.push({ index: idx ? Number(idx[1]) : 999999, block: match[0] });
      }
    }
    try { parsed = JSON.parse(String(bodyText)); } catch (error) { parsed = null; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      if (truncated) {
        var note = document.createElement("div");
        note.className = "hint";
        note.textContent = T("dash.cap.parseFailed");
        wrap.appendChild(note);
      }
      wrap.appendChild(capCategory("raw", T("dash.cap.raw"), clipText(bodyText, 20000), true));
      container.appendChild(wrap);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(parsed, "system")) {
      var sys = parsed.system;
      var sysText = typeof sys === "string" ? sys : (Array.isArray(sys) ? sys.map(summarizeBlock).join("\n\n") : JSON.stringify(sys));
      collectFragments(sysText);
      wrap.appendChild(capCategory("system", T("dash.cap.systemPrompt") + " · " + sysText.length + T("dash.cap.chars"), clipText(sysText, 80000), false));
    }
    if (Array.isArray(parsed.tools)) {
      var tools = parsed.tools;
      var toolsDet = document.createElement("details");
      toolsDet.className = "cap-cat cap-cat-group";
      var toolsSum = document.createElement("summary");
      toolsSum.textContent = T("dash.cap.tools") + " · " + tools.length + " · " + JSON.stringify(tools).length + T("dash.cap.chars");
      toolsDet.appendChild(toolsSum);
      var toolsBox = document.createElement("div");
      toolsBox.className = "cap-cat-children";
      tools.forEach(function (tool, index) {
        var name = tool && tool.name ? String(tool.name) : "(unnamed)";
        var det = capCategory("tool:" + index + ":" + name, name + " · " + JSON.stringify(tool || {}).length + T("dash.cap.chars"), clipText(prettyMaybe(JSON.stringify(tool || {})), 8000), false);
        toolsBox.appendChild(det);
      });
      toolsDet.appendChild(toolsBox);
      wrap.appendChild(toolsDet);
    }
    if (Array.isArray(parsed.messages)) {
      parsed.messages.forEach(function (message, index) {
        var role = message && message.role ? String(message.role) : "?";
        var content = message ? message.content : null;
        var lines = Array.isArray(content) ? content.map(summarizeBlock) : [summarizeBlock(content)];
        var text = lines.join("\n");
        collectFragments(text);
        wrap.appendChild(capCategory("prompt:" + index, T("dash.cap.prompt") + " #" + (index + 1) + " · " + role + " · " + text.length + T("dash.cap.chars"), clipText(text, 10000), false));
      });
    }
    var consumed = { system: true, tools: true, messages: true };
    var others = {};
    Object.keys(parsed).forEach(function (key) { if (!consumed[key]) others[key] = parsed[key]; });
    if (Object.keys(others).length) wrap.appendChild(capCategory("other", T("dash.cap.other"), clipText(prettyMaybe(JSON.stringify(others)), 12000), false));
    wrap.appendChild(capCategory("raw", T("dash.cap.raw"), clipText(prettyMaybe(bodyText), 20000), false));
    if (ccFragments.length) {
      // Hook-mode injection spreads the prompt pack over several messages as
      // <cc_purge_fragment index="i"> blocks; merge them (deduped, by index) so the
      // full prompt is readable in one place.
      var seenFragment = {};
      var uniqueFragments = ccFragments.filter(function (item) {
        if (seenFragment[item.block]) return false;
        seenFragment[item.block] = true;
        return true;
      });
      uniqueFragments.sort(function (a, b) { return a.index - b.index; });
      var combined = uniqueFragments.map(function (item) { return item.block; }).join("\n\n");
      var aggDet = document.createElement("details");
      aggDet.className = "cap-cat cap-cat-agg";
      aggDet.setAttribute("data-cap-key", keyPrefix + ":ccfragments");
      aggDet.open = Object.prototype.hasOwnProperty.call(captureCatState, keyPrefix + ":ccfragments") ? captureCatState[keyPrefix + ":ccfragments"] : false;
      var aggSum = document.createElement("summary");
      aggSum.textContent = T("dash.cap.ccPromptAgg", { n: uniqueFragments.length, chars: combined.length });
      var aggPre = document.createElement("pre");
      aggPre.className = "capture-pre cap-cat-pre";
      setCapturePreText(aggPre, clipText(combined, 80000), capturePromptLayers);
      aggDet.appendChild(aggSum);
      aggDet.appendChild(aggPre);
      wrap.insertBefore(aggDet, header.nextSibling);
    }
    container.appendChild(wrap);
  }
  function fillCaptureDetail(container, record) {
    container.textContent = "";
    var inbound = record.inbound || {};
    var upstream = record.upstream || null;
    var statusText = record.status === null || record.status === undefined ? T("dash.inProgress") : "HTTP " + record.status;
    var head = document.createElement("div");
    head.className = "capture-detail-head";
    var title = document.createElement("strong");
    title.textContent = localTime(record.startedAt) + " · " + record.method + " " + record.route + " · " + statusText + (record.model ? " · " + record.model : "");
    var controls = document.createElement("div");
    controls.className = "button-row";
    controls.style.marginTop = "0";
    var download = document.createElement("button");
    download.type = "button";
    download.className = "secondary small";
    download.textContent = T("dash.downloadJson");
    download.addEventListener("click", function () { downloadCaptureRecord(record); });
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "secondary small";
    closeBtn.textContent = T("dash.closeDetail");
    closeBtn.addEventListener("click", closeCaptureViewer);
    controls.appendChild(download);
    controls.appendChild(closeBtn);
    head.appendChild(title);
    head.appendChild(controls);
    container.appendChild(head);
    var bits = [T("dash.path") + record.path, T("dash.duration") + record.durationMs + " ms", T("dash.inbound") + (inbound.bytes || 0) + " B"];
    if (upstream) bits.push(T("dash.upstream") + upstream.bytes + " B" + (upstream.changed ? T("dash.rewrittenByRelay") : ""));
    if (record.aborted) bits.push(T("dash.aborted"));
    if (inbound.truncated || (upstream && upstream.truncated)) bits.push(T("dash.bodyTruncated"));
    var summary = document.createElement("div");
    summary.className = "muted";
    summary.style.fontSize = "12px";
    summary.style.marginTop = "6px";
    summary.textContent = bits.join(" · ");
    container.appendChild(summary);
    appendCaptureBlock(container, T("dash.capture.reqHeaders"), JSON.stringify(record.headers || {}, null, 2));
    if (inbound.omittedReason) {
      appendCaptureBlock(container, T("dash.inboundRequestBodyNotCaptured"), inbound.omittedReason);
    } else if (inbound.body === null || inbound.body === undefined) {
      appendCaptureBlock(container, T("dash.inboundRequestBody"), T("dash.noBody"));
    } else {
      renderBodyCategories(container, T("dash.capture.inboundTitleSuffix") + (inbound.truncated ? T("dash.truncated") : "") + T("dash.closingParen"), inbound.body, "inbound", Boolean(inbound.truncated));
    }
    if (upstream && upstream.changed) {
      renderBodyCategories(container, T("dash.capture.upstreamTitleSuffix") + (upstream.truncated ? T("dash.truncated") : "") + T("dash.closingParen"), upstream.body || "", "upstream", Boolean(upstream.truncated));
    }
  }
  function scrollToCaptureItem(id) {
    var items = document.querySelectorAll("[data-capture-id]");
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].getAttribute("data-capture-id") === id) { items[i].scrollIntoView({ block: "nearest" }); return; }
    }
  }
  function buildCaptureRow(entry, isOpen) {
    var row = document.createElement("div");
    row.className = "backup-row";
    var meta = document.createElement("div");
    meta.className = "backup-meta";
    var title = document.createElement("strong");
    var statusText = entry.status === null || entry.status === undefined ? (entry.aborted ? T("dash.aborted") : T("dash.inProgress")) : "HTTP " + entry.status;
    title.textContent = localTime(entry.startedAt) + " · " + entry.method + " " + entry.route + " · " + statusText;
    var detail = document.createElement("span");
    var bits = [entry.path];
    if (entry.model) bits.push(T("dash.model") + entry.model);
    if (entry.durationMs !== null && entry.durationMs !== undefined) bits.push(entry.durationMs + " ms");
    bits.push(T("dash.inbound") + (entry.inboundBytes || 0) + " B");
    if (entry.upstreamBytes !== null && entry.upstreamBytes !== undefined) bits.push(T("dash.upstream") + entry.upstreamBytes + " B" + (entry.upstreamChanged ? T("dash.rewritten") : ""));
    if (entry.inboundTruncated || entry.upstreamTruncated) bits.push(T("dash.bodyTruncated"));
    if (entry.bodyOmittedReason) bits.push(T("dash.bodyNotStored") + entry.bodyOmittedReason);
    if (entry.aborted) bits.push(T("dash.aborted2"));
    detail.textContent = bits.join(" · ");
    meta.appendChild(title);
    meta.appendChild(detail);
    var actions = document.createElement("div");
    actions.className = "button-row";
    actions.style.marginTop = "0";
    var view = document.createElement("button");
    view.type = "button";
    view.className = "secondary";
    view.textContent = isOpen ? T("dash.closeDetail") : T("dash.view");
    view.setAttribute("data-capture-view", entry.id);
    view.addEventListener("click", function () { openCapture(entry.id); });
    var remove = document.createElement("button");
    remove.type = "button";
    remove.className = "secondary";
    remove.textContent = T("dash.delete");
    remove.addEventListener("click", async function () {
      if (!window.confirm(T("dash.deleteThisCapture"))) return;
      try {
        await apiPost("/__cc_purge/api/capture", { action: "delete", id: entry.id });
        if (captureViewId === entry.id) closeCaptureViewer();
        await load();
      } catch (error) { setNotice("adminMessage", T("dash.failedToDeleteCapture") + error.message, "bad"); }
    });
    actions.appendChild(view);
    actions.appendChild(remove);
    row.appendChild(meta);
    row.appendChild(actions);
    return row;
  }
  async function openCapture(id) {
    if (captureViewId === id) { closeCaptureViewer(); return; }
    if (captureViewId !== id) captureViewerData = null;
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "read", id: id });
      captureViewId = id;
      captureViewerData = result.record;
      capturePromptLayers = Array.isArray(result.promptLayers) ? result.promptLayers : [];
      captureForceRender = true;
      renderCapture(captureState);
      scrollToCaptureItem(id);
    } catch (error) {
      setNotice("adminMessage", T("dash.failedToReadCapture") + error.message, "bad");
    }
  }
  function renderCapture(state) {
    captureState = state || { enabled: false, entries: [], count: 0, maxEntries: 0, maxBodyBytes: 0 };
    var status = captureState.enabled
      ? T("dash.capturingRemaining") + Math.ceil((captureState.remainingMs || 0) / 1000) + T("dash.sSaved") + (captureState.count || 0) + " / " + captureState.maxEntries + T("dash.entriesPerEntryLimit") + captureState.maxBodyBytes + T("dash.bytes")
      : T("dash.capture.offHint");
    E("captureStatus").textContent = status;
    var entries = Array.isArray(captureState.entries) ? captureState.entries : [];
    var sig = JSON.stringify({
      enabled: Boolean(captureState.enabled),
      count: captureState.count || 0,
      max: captureState.maxEntries || 0,
      maxBytes: captureState.maxBodyBytes || 0,
      viewId: captureViewId,
      recordId: captureViewerData ? captureViewerData.id : null,
      entries: entries.map(function (entry) {
        return [entry.id, entry.status, entry.durationMs, entry.aborted, entry.inboundBytes, entry.upstreamBytes, entry.upstreamChanged, entry.inboundTruncated, entry.upstreamTruncated, entry.bodyOmittedReason];
      })
    });
    if (!captureForceRender && sig === lastCaptureSig) return;
    var animateOpen = captureViewId !== null && captureViewId !== lastCaptureOpenId;
    var list = E("captureList");
    var existing = {};
    Array.prototype.forEach.call(list.querySelectorAll(".capture-item[data-capture-id]"), function (node) {
      existing[node.getAttribute("data-capture-id")] = node;
    });
    if (!entries.length) {
      list.textContent = captureState.enabled ? T("dash.capture.emptyList") : T("dash.captureIsOff");
    } else if (!list.querySelector(".capture-item")) {
      list.textContent = "";
    }
    var seen = {};
    var prevNode = null;
    entries.forEach(function (entry) {
      seen[entry.id] = true;
      var isOpen = captureViewId === entry.id;
      var item = existing[entry.id] || null;
      if (!item) {
        item = document.createElement("div");
        item.setAttribute("data-capture-id", entry.id);
      }
      var wantClass = "capture-item" + (isOpen ? " open" : "");
      if (item.className !== wantClass) item.className = wantClass;
      // Rebuild only the row when its displayed fields changed; the detail node
      // stays attached so inner <pre> scroll, selection and open categories survive polls.
      var rowSig = JSON.stringify([isOpen, entry]);
      if (item.__rowSig !== rowSig) {
        item.__rowSig = rowSig;
        var row = buildCaptureRow(entry, isOpen);
        var oldRow = item.firstElementChild && item.firstElementChild.classList.contains("backup-row") ? item.firstElementChild : null;
        if (oldRow) item.replaceChild(row, oldRow); else item.insertBefore(row, item.firstChild);
      }
      var detailBox = item.querySelector(".capture-detail");
      if (isOpen) {
        var canReuse = detailBox && captureViewerData && detailBox.getAttribute("data-record-id") === captureViewerData.id;
        if (!canReuse) {
          var fresh = document.createElement("div");
          fresh.className = "capture-detail" + (animateOpen ? "" : " no-anim");
          if (captureViewerData && captureViewerData.id === entry.id) {
            fillCaptureDetail(fresh, captureViewerData);
            fresh.setAttribute("data-record-id", captureViewerData.id);
          } else {
            fresh.textContent = T("dash.captureDetail");
          }
          if (detailBox) item.replaceChild(fresh, detailBox); else item.appendChild(fresh);
        }
      } else if (detailBox) {
        item.removeChild(detailBox);
      }
      var ref = prevNode ? prevNode.nextElementSibling : list.firstElementChild;
      if (item !== ref) list.insertBefore(item, ref || null);
      prevNode = item;
    });
    Array.prototype.forEach.call(list.querySelectorAll(".capture-item[data-capture-id]"), function (node) {
      if (!seen[node.getAttribute("data-capture-id")]) list.removeChild(node);
    });
    lastCaptureSig = sig;
    lastCaptureOpenId = captureViewId;
    captureForceRender = false;
    if (captureViewId && !entries.some(function (entry) { return entry.id === captureViewId; })) closeCaptureViewer();
  }
  function scrollToBackupItem(id) {
    var items = document.querySelectorAll("[data-backup-id]");
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].getAttribute("data-backup-id") === id) { items[i].scrollIntoView({ block: "nearest" }); return; }
    }
  }
  function closeBackupDiff() {
    backupDiffId = null;
    backupDiffData = null;
    renderBackups((lastData && lastData.admin && lastData.admin.backups) || []);
  }
  function fillBackupDiff(container, report) {
    container.textContent = "";
    var head = document.createElement("div");
    head.className = "capture-detail-head";
    var title = document.createElement("strong");
    title.textContent = T("dash.backupDiffTitle") + (report && report.id ? " · " + report.id : "");
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "secondary small";
    closeBtn.textContent = T("dash.diffClose");
    closeBtn.addEventListener("click", closeBackupDiff);
    head.appendChild(title);
    head.appendChild(closeBtn);
    container.appendChild(head);
    var files = report && Array.isArray(report.files) ? report.files : [];
    var changed = files.filter(function (file) { return file.status !== "same"; });
    if (!changed.length) {
      var note = document.createElement("div");
      note.className = "hint";
      note.textContent = T("dash.diffNoChanges");
      container.appendChild(note);
      return;
    }
    changed.forEach(function (file) {
      var block = document.createElement("div");
      block.className = "diff-file";
      var fh = document.createElement("div");
      fh.className = "diff-file-head";
      var nameEl = document.createElement("strong");
      nameEl.textContent = file.path;
      var badge = document.createElement("span");
      badge.className = "pill " + (file.status === "changed" ? "warn" : file.status === "added" ? "ok" : "bad");
      badge.textContent = file.status === "changed" ? T("dash.diffChanged") : file.status === "added" ? T("dash.diffAdded") : file.status === "removed" ? T("dash.diffRemoved") : T("dash.diffSame");
      var counts = document.createElement("span");
      counts.className = "diff-counts";
      counts.textContent = "+" + (file.added || 0) + " / -" + (file.removed || 0) + (file.truncated ? " · " + T("dash.diffTruncated") : "");
      fh.appendChild(nameEl);
      fh.appendChild(badge);
      fh.appendChild(counts);
      block.appendChild(fh);
      var opsBox = document.createElement("pre");
      opsBox.className = "diff-lines capture-pre";
      (file.ops || []).forEach(function (entry) {
        var line = document.createElement("span");
        line.className = "diff-line " + entry.op;
        if (entry.op === "skip") line.textContent = "⋯";
        else line.textContent = (entry.op === "add" ? "+ " : entry.op === "del" ? "- " : "  ") + entry.text;
        opsBox.appendChild(line);
      });
      block.appendChild(opsBox);
      container.appendChild(block);
    });
  }
  function openBackupDiff(backup) {
    if (backupDiffId === backup.id) { closeBackupDiff(); return; }
    backupDiffId = backup.id;
    backupDiffData = null;
    renderBackups((lastData && lastData.admin && lastData.admin.backups) || []);
    scrollToBackupItem(backup.id);
    apiPost("/__cc_purge/api/backup/diff", { id: backup.id }).then(function (report) {
      if (backupDiffId !== backup.id) return;
      backupDiffData = report;
      renderBackups((lastData && lastData.admin && lastData.admin.backups) || []);
      scrollToBackupItem(backup.id);
    }).catch(function (error) {
      if (backupDiffId !== backup.id) return;
      backupDiffId = null;
      backupDiffData = null;
      renderBackups((lastData && lastData.admin && lastData.admin.backups) || []);
      setNotice("adminMessage", T("dash.diffFailed") + error.message, "bad");
    });
  }
  function renderBackups(backups) {
    var list = E("backupList");
    list.textContent = "";
    if (!backups || !backups.length) {
      list.textContent = T("dash.noBackups");
      return;
    }
    backups.forEach(function (backup) {
      var isOpen = backupDiffId === backup.id;
      var entry = document.createElement("div");
      entry.className = "backup-entry" + (isOpen ? " open" : "");
      entry.setAttribute("data-backup-id", backup.id);
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var id = document.createElement("strong");
      id.textContent = backup.id;
      var detail = document.createElement("span");
      detail.textContent = localTime(backup.createdAt) + " · " + String(backup.reason || "") + " · " + (backup.files === null || backup.files === undefined ? T("dash.manifestDamaged") : backup.files + T("dash.files"));
      meta.appendChild(id);
      meta.appendChild(detail);
      row.appendChild(meta);
      var actions = document.createElement("div");
      actions.className = "button-row";
      actions.style.marginTop = "0";
      var hasFiles = !backup.damaged && backup.files !== null && backup.files !== undefined;
      if (can("writeBackup") && hasFiles) {
        var diffButton = document.createElement("button");
        diffButton.type = "button";
        diffButton.className = "secondary";
        diffButton.textContent = isOpen ? T("dash.diffClose") : T("dash.diff");
        diffButton.setAttribute("data-backup-diff", backup.id);
        diffButton.addEventListener("click", function () { openBackupDiff(backup); });
        actions.appendChild(diffButton);
        var button = document.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = T("dash.restore");
        button.addEventListener("click", async function () {
          if (!window.confirm(T("dash.restoreBackup") + backup.id + T("dash.backup.confirmRestoreSuffix"))) return;
          try {
            var result = await apiPost("/__cc_purge/api/restore", { id: backup.id });
            setNotice("adminMessage", T("dash.restored") + result.restored + T("dash.safetyBackup") + result.safety, "ok");
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", T("dash.restoreFailed") + error.message, "bad"); }
        });
        actions.appendChild(button);
        var downloadButton = document.createElement("button");
        downloadButton.type = "button";
        downloadButton.className = "secondary";
        downloadButton.textContent = T("dash.download");
        downloadButton.addEventListener("click", async function () {
          try {
            var bundle = await apiPost("/__cc_purge/api/backup/download", { id: backup.id });
            var blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
            var url = URL.createObjectURL(blob);
            var anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = "cc-purge-backup-" + backup.id + ".json";
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
            URL.revokeObjectURL(url);
            setNotice("adminMessage", T("dash.backupBundleDownloadStarted") + backup.id, "ok");
          } catch (error) { setNotice("adminMessage", T("dash.downloadFailed") + error.message, "bad"); }
        });
        actions.appendChild(downloadButton);
      }
      if (can("writeBackup")) {
        var deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "secondary danger";
        deleteButton.textContent = T("dash.delete");
        deleteButton.addEventListener("click", async function () {
          if (!window.confirm(T("dash.deleteBackup") + backup.id + T("dash.thisCannotBeUndone"))) return;
          try {
            await apiPost("/__cc_purge/api/backup/delete", { id: backup.id });
            setNotice("adminMessage", T("dash.backupDeleted") + backup.id, "ok");
            if (backupDiffId === backup.id) { backupDiffId = null; backupDiffData = null; }
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", T("dash.deleteFailed") + error.message, "bad"); }
        });
        actions.appendChild(deleteButton);
      }
      row.appendChild(actions);
      entry.appendChild(row);
      if (isOpen) {
        var diffBox = document.createElement("div");
        diffBox.className = "backup-diff";
        if (backupDiffData && backupDiffData.id === backup.id) fillBackupDiff(diffBox, backupDiffData);
        else diffBox.textContent = T("dash.diffLoading");
        entry.appendChild(diffBox);
      }
      list.appendChild(entry);
    });
  }
  function renderAudit(entries) {
    adminAuditEntries = entries || [];
    var auditSig = JSON.stringify(adminAuditEntries) + "|" + auditFilterValue;
    if (auditSig === lastAuditSig) return;
    lastAuditSig = auditSig;
    var list = E("auditList");
    list.textContent = "";
    var filtered = adminAuditEntries.filter(function (entry) {
      return !auditFilterValue || JSON.stringify(entry).toLowerCase().indexOf(auditFilterValue) !== -1;
    });
    if (!filtered.length) {
      list.textContent = adminAuditEntries.length ? T("dash.noMatchingAuditRecords") : T("dash.noAdminActionsRecordedYet");
      return;
    }
    filtered.forEach(function (entry) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var action = document.createElement("strong");
      action.textContent = String(entry.action || "?") + (entry.role ? " · " + String(entry.role) : "") + " · " + String(entry.result || "");
      var detail = document.createElement("span");
      var parts = [localTime(entry.at)];
      if (entry.fields && entry.fields.length) parts.push(T("dash.fields") + entry.fields.join(", "));
      if (entry.routes && entry.routes.length) parts.push("routes: " + entry.routes.join(", "));
      if (entry.backup) parts.push(T("dash.backup") + entry.backup);
      if (entry.safety) parts.push(T("dash.safetyBackup2") + entry.safety);
      detail.textContent = parts.join(" · ");
      meta.appendChild(action);
      meta.appendChild(detail);
      row.appendChild(meta);
      list.appendChild(row);
    });
  }
  function renderSkills(skills) {
    var list = E("skillList");
    var items = skills && Array.isArray(skills.items) ? skills.items : [];
    E("skillSummary").textContent = T("dash.skillsReadOnly") + items.length;
    list.textContent = "";
    if (!items.length) {
      list.textContent = T("dash.noSkillsAvailable");
      return;
    }
    items.forEach(function (skill) {
      var row = document.createElement("div");
      row.className = "skill-item";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var name = document.createElement("strong");
      name.textContent = String(skill.name || "");
      var description = document.createElement("span");
      description.textContent = String(skill.description || "");
      meta.appendChild(name);
      meta.appendChild(description);
      row.appendChild(meta);
      list.appendChild(row);
    });
  }
  function skillTemplate(name) {
    return "---\nname: " + name + "\ndescription: Describe when this skill should be used.\n---\n\n# " + name + "\n\nAdd instructions here.\n";
  }
  function highlightSkill(folder) {
    var rows = document.querySelectorAll("[data-skill-folder]");
    for (var i = 0; i < rows.length; i += 1) {
      if (rows[i].getAttribute("data-skill-folder") === folder) {
        var flashTarget = rows[i].querySelector(".skill-row") || rows[i];
        flashTarget.scrollIntoView({ block: "center", behavior: "smooth" });
        flashTarget.classList.remove("flash");
        void flashTarget.offsetWidth;
        flashTarget.classList.add("flash");
        return;
      }
    }
  }
  function currentUserSkills() {
    return (lastData && lastData.admin && lastData.admin.userSkills) || { items: [] };
  }
  function skillEntry(folder) {
    var entries = document.querySelectorAll("[data-skill-folder]");
    for (var i = 0; i < entries.length; i += 1) if (entries[i].getAttribute("data-skill-folder") === folder) return entries[i];
    return null;
  }
  function closeSkillEditor() {
    skillEditingCreate = false;
    skillEditingFolder = null;
    skillEditingRaw = "";
    if (E("userSkillList")) renderUserSkills(currentUserSkills());
  }
  function buildSkillEditor() {
    var wrap = document.createElement("div");
    wrap.className = "skill-editor-inline";
    var head = document.createElement("div");
    head.className = "skill-editor-head";
    head.textContent = skillEditingCreate ? T("dash.newUserSkill") : T("dash.editSkill") + String(skillEditingFolder || "");
    wrap.appendChild(head);
    var grid = document.createElement("div");
    grid.className = "form-grid";
    var nameField = document.createElement("div");
    nameField.className = "form-field";
    var nameLabel = document.createElement("label");
    nameLabel.setAttribute("for", "skillNameInput");
    nameLabel.textContent = T("dash.skills.nameLabel");
    var nameInput = document.createElement("input");
    nameInput.id = "skillNameInput";
    nameInput.type = "text";
    nameInput.autocomplete = "off";
    nameInput.spellcheck = false;
    nameInput.placeholder = "my-skill";
    nameInput.value = skillEditingCreate ? "new-skill" : String(skillEditingFolder || "");
    nameInput.disabled = !skillEditingCreate;
    nameField.appendChild(nameLabel);
    nameField.appendChild(nameInput);
    grid.appendChild(nameField);
    wrap.appendChild(grid);
    var rawField = document.createElement("div");
    rawField.className = "form-field wide";
    rawField.style.marginTop = "12px";
    var rawLabel = document.createElement("label");
    rawLabel.setAttribute("for", "skillRawInput");
    rawLabel.textContent = T("dash.skills.rawLabel");
    var rawInput = document.createElement("textarea");
    rawInput.id = "skillRawInput";
    rawInput.rows = 14;
    rawInput.spellcheck = false;
    rawInput.value = skillEditingCreate ? skillTemplate("new-skill") : String(skillEditingRaw || "");
    rawField.appendChild(rawLabel);
    rawField.appendChild(rawInput);
    wrap.appendChild(rawField);
    var buttons = document.createElement("div");
    buttons.className = "button-row";
    var save = document.createElement("button");
    save.type = "button";
    save.id = "saveSkillBtn";
    save.textContent = T("dash.saveSkill");
    save.addEventListener("click", async function () {
      var name = String(nameInput.value || "").trim();
      var raw = String(rawInput.value || "");
      if (skillSaving) return;
      skillSaving = true;
      save.disabled = true;
      try {
        var result = await apiPost("/__cc_purge/api/skills/save", { name: name, raw: raw, create: skillEditingCreate });
        setNotice("adminMessage", (result.created ? T("dash.skillCreated") : T("dash.skillUpdated")) + name, "ok");
        skillEditingCreate = false;
        skillEditingFolder = null;
        skillEditingRaw = "";
        adminLoaded = false;
        await load();
        highlightSkill(name);
      } catch (error) {
        setNotice("adminMessage", T("dash.failedToSaveSkill") + error.message, "bad");
      } finally { skillSaving = false; save.disabled = false; }
    });
    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.id = "cancelSkillBtn";
    cancel.className = "secondary";
    cancel.textContent = T("dash.cancel");
    cancel.addEventListener("click", closeSkillEditor);
    buttons.appendChild(save);
    buttons.appendChild(cancel);
    wrap.appendChild(buttons);
    wrap.addEventListener("keydown", function (event) { if (event.key === "Escape") closeSkillEditor(); });
    return wrap;
  }
  function renderUserSkills(userSkills) {
    var list = E("userSkillList");
    var items = userSkills && Array.isArray(userSkills.items) ? userSkills.items : [];
    E("userSkillCount").textContent = String(items.length);
    list.textContent = "";
    if (skillEditingCreate) {
      var createEntry = document.createElement("div");
      createEntry.className = "skill-entry skill-entry-new";
      createEntry.appendChild(buildSkillEditor());
      list.appendChild(createEntry);
    }
    if (!items.length && !skillEditingCreate) {
      list.textContent = T("dash.noUserSkills");
      return;
    }
    items.forEach(function (skill) {
      var folder = String(skill.folder || "");
      var editing = !skillEditingCreate && skillEditingFolder === folder;
      var entry = document.createElement("div");
      entry.className = "skill-entry" + (editing ? " open" : "");
      entry.setAttribute("data-skill-folder", folder);
      var row = document.createElement("div");
      row.className = "backup-row skill-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var name = document.createElement("strong");
      name.textContent = String(skill.name || folder);
      var description = document.createElement("span");
      description.textContent = String(skill.description || "") + (skill.editable ? "" : T("dash.readOnlySymlinkSpecialFile")) + " · " + folder;
      meta.appendChild(name);
      meta.appendChild(description);
      row.appendChild(meta);
      if (can("writeSkills") && skill.editable) {
        var actions = document.createElement("div");
        actions.className = "button-row";
        actions.style.marginTop = "0";
        var editButton = document.createElement("button");
        editButton.type = "button";
        editButton.className = "secondary";
        editButton.textContent = editing ? T("dash.cancel") : T("dash.edit");
        editButton.addEventListener("click", async function () {
          if (editing) { closeSkillEditor(); return; }
          try {
            var data = await apiPost("/__cc_purge/api/skills/read", { name: skill.folder });
            skillEditingCreate = false;
            skillEditingFolder = folder;
            skillEditingRaw = data.skill.raw;
            renderUserSkills(currentUserSkills());
            var ta = E("skillRawInput");
            if (ta) ta.focus();
            var opened = skillEntry(folder);
            if (opened) opened.scrollIntoView({ block: "nearest" });
          } catch (error) { setNotice("adminMessage", T("dash.failedToReadSkill") + error.message, "bad"); }
        });
        actions.appendChild(editButton);
        var deleteButton = document.createElement("button");
        deleteButton.type = "button";
        deleteButton.className = "secondary danger";
        deleteButton.textContent = T("dash.delete");
        deleteButton.addEventListener("click", async function () {
          if (!window.confirm(T("dash.deleteUserSkill") + skill.folder + T("dash.skills.confirmDeleteSuffix"))) return;
          try {
            await apiPost("/__cc_purge/api/skills/delete", { name: skill.folder });
            setNotice("adminMessage", T("dash.skillDeletedAndBackedUp") + skill.folder, "ok");
            if (skillEditingFolder === folder) { skillEditingCreate = false; skillEditingFolder = null; skillEditingRaw = ""; }
            adminLoaded = false;
            await load();
          } catch (error) { setNotice("adminMessage", T("dash.failedToDeleteSkill") + error.message, "bad"); }
        });
        actions.appendChild(deleteButton);
        row.appendChild(actions);
      }
      entry.appendChild(row);
      if (editing) entry.appendChild(buildSkillEditor());
      list.appendChild(entry);
    });
  }
  function renderDoctor(report) {
    var list = E("doctorResult");
    list.textContent = "";
    if (!report || !Array.isArray(report.checks)) {
      list.textContent = T("dash.doctorReturnedNoResult");
      return;
    }
    report.checks.forEach(function (check) {
      var row = document.createElement("div");
      row.className = "backup-row";
      var meta = document.createElement("div");
      meta.className = "backup-meta";
      var title = document.createElement("strong");
      title.textContent = (check.ok ? (check.warning ? "WARN" : "OK") : "FAIL") + " · " + String(check.name || "");
      var detail = document.createElement("span");
      detail.textContent = String(check.detail || "");
      meta.appendChild(title);
      meta.appendChild(detail);
      row.appendChild(meta);
      list.appendChild(row);
    });
  }
  async function waitForRelayRestart(oldPid) {
    for (var i = 0; i < 40; i += 1) {
      await new Promise(function (resolve) { setTimeout(resolve, 700); });
      try {
        var response = await fetch("/__cc_purge/dashboard.json", { cache: "no-store" });
        if (!response.ok) continue;
        var data = await response.json();
        if (data.relay && data.relay.pid && data.relay.pid !== oldPid) {
          adminLoaded = false;
          await load();
          setNotice("unlockMessage", T("dash.relaySafelyRestartedNewPid") + data.relay.pid + T("dash.restart.expiredSuffix"), "ok");
          return;
        }
      } catch (error) { /* relay is between processes */ }
    }
    setNotice("adminMessage", T("dash.restart.timeout"), "bad");
  }
  function renderAdmin(admin, auth) {
    var unlocked = Boolean(auth && auth.authenticated);
    adminPermissions = unlocked && Array.isArray(auth.permissions) ? auth.permissions : [];
    E("adminLocked").hidden = unlocked;
    E("adminUnlocked").hidden = !unlocked;
    E("modePill").textContent = unlocked ? T("dash.adminSession") : T("dash.readOnlyLocalView");
    E("modePill").className = "pill" + (unlocked ? " warn" : "");
    setEditorLock(!unlocked);
    if (!unlocked) {
      adminLoaded = false;
      builtTabs = {};
      adminPermissions = [];
      E("captureSection").hidden = true;
      var lockedCaptureTab = E("tabCapture");
      if (lockedCaptureTab) lockedCaptureTab.hidden = true;
      if (currentTab === "capture") showTab("overview");
      if (captureViewId) closeCaptureViewer();
      return;
    }
    E("adminRolePill").textContent = T("dash.role") + String(auth.role || "admin") + T("dash.permissions") + (adminPermissions.join(", ") || "readAdmin");
    var captureAllowed = can("readCapture") && Boolean(admin && admin.capture);
    E("captureSection").hidden = !captureAllowed;
    var captureTab = E("tabCapture");
    if (captureTab) captureTab.hidden = !captureAllowed;
    if (!captureAllowed && currentTab === "capture") showTab("overview");
    if (captureAllowed) {
      if (currentTab === "capture") renderCapture(admin.capture);
    } else if (captureViewId) closeCaptureViewer();
    if (admin && !admin.error && currentTab === "audit") renderAudit(admin.audit || []);
    if (!admin || admin.error) {
      if (!adminLoaded) setNotice("adminMessage", T("dash.configUnavailable") + (admin && admin.error ? admin.error : T("dash.noAdminData")), "bad");
      adminLoaded = true;
      return;
    }
    if (!adminLoaded) {
      builtTabs = {};
      adminMtime = admin.mtimeMs;
      adminBaseline = admin.config || {};
      adminRouteTransforms = admin.routeTransforms || {};
      adminRouteRewrites = admin.routeRewrites || {};
      E("saveConfigBtn").hidden = !can("writeConfig");
      E("configDiff").hidden = !can("writeConfig");
      E("saveRelayBtn").hidden = !can("writeRelay");
      E("createBackupBtn").hidden = !can("writeBackup");
      E("saveBackupPolicyBtn").hidden = !can("writeBackup");
      E("pruneBackupsBtn").hidden = !can("writeBackup");
      E("backupKeep").disabled = !can("writeBackup");
      E("backupAuto").disabled = !can("writeBackup");
      E("runDoctorBtn").hidden = !can("doctor");
      E("restartRelayBtn").hidden = !can("restart");
      E("newSkillBtn").hidden = !can("writeSkills");
      if (admin.backupPolicy) {
        E("backupKeep").value = admin.backupPolicy.keep;
        E("backupAuto").checked = admin.backupPolicy.autoPrune !== false;
      }
    }
    // Only render the visible tab; hidden tabs are (re)built lazily when opened.
    if (currentTab === "config" && !builtTabs.config) {
      builtTabs.config = true;
      buildConfigForm(admin.config || {});
      updateConfigDiff();
    }
    if (currentTab === "relay" && !builtTabs.relay) {
      builtTabs.relay = true;
      renderRelayForm();
      renderTransformsForm();
    }
    if (currentTab === "backups" && !builtTabs.backups) {
      builtTabs.backups = true;
      renderBackups(admin.backups || []);
    }
    if (currentTab === "skills" && !builtTabs.skills) {
      builtTabs.skills = true;
      renderUserSkills(admin.userSkills || { items: [] });
      closeSkillEditor();
    }
    adminLoaded = true;
  }
  var EDITOR_IDS = ["configEditor", "relayEditor", "backupsEditor", "skillsEditor", "auditEditor", "maintenanceEditor"];
  var LOCKED_IDS = ["configLocked", "relayLocked", "backupsLocked", "skillsLocked", "auditLocked", "maintenanceLocked"];
  function setEditorLock(locked) {
    EDITOR_IDS.forEach(function (id) { var node = E(id); if (node) node.hidden = locked; });
    LOCKED_IDS.forEach(function (id) { var node = E(id); if (node) node.hidden = !locked; });
  }
  function render(d) {
    lastData = d;
    var p = d.plugin || {};
    var pc = p.config || {};
    var pm = pc.mod || {};
    var r = d.relay || {};
    var rc = r.config || {};
    var st = p.modStatus || {};
    var data = st.available ? (st.data || {}) : null;
    var pb = p.promptBudget || {};
    var pbReady = pb.available === true;
    var pbKind = pb.state === "over" ? "bad" : pb.state === "near" ? "warn" : "ok";
    var mode = pm.nativePrompt ? (pm.nativeFallback ? "native auto" : "native system prompt") : "settings hooks";
    E("ver").textContent = "v" + (d.version || "");
    E("updated").textContent = T("dash.updated") + new Date(d.generatedAt).toLocaleTimeString() + T("dash.relayUptime") + fmtAge(r.uptimeMs).replace(T("dash.uptimeTrim"), "");
    if (currentTab !== "overview") { renderAdmin(d.admin || null, d.auth || {}); return; }
    renderBadges("pluginBadges", [
      [T("dash.plugin") + val(pc.enabled), pc.enabled === true ? "ok" : "warn"],
      ["Mod " + val(pm.enabled), pm.enabled === true ? "ok" : "warn"],
      [mode, pm.nativePrompt ? "ok" : ""],
      [T("dash.config") + (pc.ok === false ? T("dash.error") : T("dash.readable")), pc.ok === false ? "bad" : "ok"],
      [T("dash.promptBudget") + (pbReady ? pb.percent + "%" : "—"), pbReady ? pbKind : ""]
    ]);
    renderKv("pluginKv", [
      [T("dash.configExists"), pc.exists === false ? T("dash.noDefaultsInUse") : T("dash.yes")],
      [T("dash.injectionLayers"), ["main", "boost", "protocol"].filter(function (k) { return pc.injection && pc.injection[k] === true; }).join(", ") || T("dash.none")],
      ["maxChunkChars", pc.injection && pc.injection.maxChunkChars],
      [T("dash.promptBudget2"), pbReady ? pb.totalChars + " / " + pb.limitChars + T("dash.chars") + pb.percent + T("dash.percentClose") + (pb.state === "over" ? T("dash.overLimitTruncated") : pb.state === "near" ? T("dash.nearLimit") : T("dash.plenty")) : T("dash.unavailable")],
      [T("dash.promptFragments"), pbReady ? pb.fragments + " / " + pb.maxSegments + T("dash.fragmentsPerFragmentLimit") + pb.maxChunkChars + T("dash.chars2") : "—"],
      [T("dash.promptLayers"), pbReady ? (pb.layers || []).map(function (l) { return l.layer + " " + l.chars + (l.source === "custom" ? T("dash.custom") : ""); }).join(" · ") || T("dash.none") : "—"],
      [T("dash.refusalRetry"), pc.refusalRetry && pc.refusalRetry.enabled ? "ON · maxAttempts=" + pc.refusalRetry.maxAttempts : "OFF"],
      [T("dash.modelFilterCount"), pc.filters && pc.filters.models ? pc.filters.models.length : 0],
      [T("dash.toolRules"), "deny=" + (pm.denyTools || []).length + " · hide=" + (pm.hideTools || []).length + " · notes=" + (pm.toolNotes || []).length],
      [T("dash.declaredSkills"), p.skills && p.skills.count !== undefined ? p.skills.count : "—"],
      [T("dash.customPromptLayers"), (p.customPromptLayers || []).join(", ") || T("dash.none")]
    ]);
    var meter = E("promptBudget");
    meter.hidden = !pbReady;
    if (pbReady) {
      meter.className = "meter" + (pb.state === "near" ? " near" : pb.state === "over" ? " over" : "");
      E("promptBudgetFill").style.width = Math.min(100, Math.max(0, pb.percent)) + "%";
    }
    renderSkills(p.skills || null);
    renderBadges("relayBadges", [
      ["Relay " + (r.version || "—"), r.version ? "ok" : "bad"],
      [rc.routes ? rc.routes.length + T("dash.routeS") : T("dash.noRoutes"), rc.routes && rc.routes.length ? "" : "warn"]
    ]);
    renderKv("relayKv", [
      ["PID", r.pid],
      [T("dash.listen"), rc.listen ? rc.listen.host + ":" + rc.listen.port : "—"],
      [T("dash.timeout"), rc.timeoutMs ? Math.round(rc.timeoutMs / 1000) + T("dash.s") : "—"],
      ["Routes", (rc.routes || []).map(function (route) { return route.name; }).join(", ")],
      ["Early retry", (rc.routes || []).map(function (route) { return route.name + "=" + (route.earlyRetry ? "ON" : "OFF"); }).join(", ")]
    ]);
    var readiness = p.readiness || {};
    var readyText = readiness.present ? (readiness.fresh ? "fresh" : "stale") : T("dash.noFile");
    renderKv("nativeKv", [
      ["nativePrompt", pm.nativePrompt],
      ["nativeFallback", pm.nativeFallback],
      ["readiness", readyText],
      ["hook observed", data ? data.nativeCompose.observed : null],
      [T("dash.actuallyInjected"), data ? data.nativeCompose.injected : null],
      [T("dash.snapshotVersion"), data ? data.pluginVersion : "—"],
      [T("dash.snapshotTime"), data ? fmtAge(st.ageMs) : T("dash.noModSnapshotYet")]
    ]);
    if (data) {
      var c = data.counts || {};
      var sh = c.turnShadow || {};
      var rules = data.rules || {};
      renderKv("modKv", [
        [T("dash.pluginVersion"), data.pluginVersion],
        [T("dash.configState"), data.configOk ? "ok" : "malformed"],
        [T("dash.toolCalls"), c.toolCalls],
        ["turn.steps", sh.steps],
        ["thinking chars", sh.thinkingChars],
        ["text chars", sh.textChars],
        ["input chars", sh.inputChars],
        [T("dash.reasoningHits"), sh.reasoningRefusalHits],
        [T("dash.toolRuleCounts"), "deny=" + rules.deny + " · hide=" + rules.hide + " · notes=" + rules.toolNotes],
        [T("dash.updated2"), fmtAge(st.ageMs)]
      ]);
    } else {
      renderKv("modKv", [
        [T("dash.status"), T("dash.noSnapshotYet")],
        [T("dash.note"), T("dash.mod.snapshotNote")]
      ]);
    }
    E("stats").textContent = "";
    var s = r.stats || {};
    [
      ["observed streams", s.observedStreams],
      ["completed streams", s.completedStreams],
      ["reasoning refusal", s.reasoningRefusalMatches],
      ["text refusal", s.textRefusalMatches],
      ["tool-use streams", s.toolUseStreams],
      ["earlyRetry requests", s.earlyRetryRequests],
      ["earlyRetry attempts", s.earlyRetryAttempts],
      ["earlyRetry aborted", s.earlyRetryAborted],
      ["earlyRetry exhausted", s.earlyRetryExhausted],
      ["buffer overflows", s.earlyRetryBufferOverflows],
      ["transform requests", s.transformRequests],
      ["transform applied", s.transformApplied],
      ["condition skipped", s.transformConditionSkipped],
      ["system rewrites", s.transformSystemChanges],
      ["tools removed", s.transformToolsRemoved],
      ["tool notes", s.transformToolNotes]
    ].forEach(function (row) { addStat(row[0], row[1]); });
    E("pluginConfig").textContent = JSON.stringify(pc, null, 2);
    E("relayConfig").textContent = JSON.stringify(rc, null, 2);
    E("raw").textContent = JSON.stringify(d, null, 2);
    renderAdmin(d.admin || null, d.auth || {});
  }
  async function load() {
    try {
      var response = await fetch("/__cc_purge/dashboard.json", { cache: "no-store" });
      if (!response.ok) throw new Error("HTTP " + response.status);
      var data = await response.json();
      render(data);
      var conn = E("conn");
      conn.textContent = T("dash.connected");
      conn.className = "pill ok";
    } catch (error) {
      if (typeof console !== "undefined" && console.error) console.error("dashboard load failed:", error);
      var c = E("conn");
      c.textContent = T("dash.connectionFailed");
      c.className = "pill bad";
    }
  }
  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-tab]"));
  var panes = Array.prototype.slice.call(document.querySelectorAll("[data-pane]"));
  var currentTab = "overview";
  function tabAvailable(name) {
    var btn = tabs.filter(function (b) { return b.getAttribute("data-tab") === name; })[0];
    return Boolean(btn && !btn.hidden);
  }
  function showTab(name) {
    if (!tabAvailable(name)) name = "overview";
    currentTab = name;
    tabs.forEach(function (b) {
      var on = b.getAttribute("data-tab") === name;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    panes.forEach(function (p) { p.hidden = p.getAttribute("data-pane") !== name; });
  }
  function gotoHash(name) {
    showTab(name);
    if (window.location.hash !== "#" + name) window.history.replaceState(null, "", "#" + name);
    if (lastData) render(lastData);
  }
  tabs.forEach(function (b) { b.addEventListener("click", function () { gotoHash(b.getAttribute("data-tab")); }); });
  document.addEventListener("click", function (event) {
    var el = event.target;
    while (el && el !== document && !(el.getAttribute && el.getAttribute("data-goto"))) el = el.parentElement;
    if (!el || el === document) return;
    gotoHash(el.getAttribute("data-goto"));
  });
  window.addEventListener("hashchange", function () {
    var name = String(window.location.hash || "").replace(/^#/, "");
    if (name && name !== currentTab) { showTab(name); if (lastData) render(lastData); }
  });
  var langSelect = E("langSelect");
  if (langSelect) {
    var langParams = new URLSearchParams(window.location.search);
    var requestedLang = langParams.get("lang") || "";
    langSelect.value = requestedLang;
    if (langSelect.value !== requestedLang) langSelect.value = "";
    langSelect.addEventListener("change", function () {
      var next = new URL(window.location.href);
      if (langSelect.value) next.searchParams.set("lang", langSelect.value);
      else next.searchParams.delete("lang");
      window.location.href = next.toString();
    });
  }
  showTab(String(window.location.hash || "").replace(/^#/, "") || "overview");
  function schedule() {
    if (timer) clearInterval(timer);
    timer = auto.checked ? setInterval(load, 2000) : null;
  }
  E("refresh").addEventListener("click", load);
  auto.addEventListener("change", schedule);
  E("auditFilter").addEventListener("input", function () {
    auditFilterValue = String(E("auditFilter").value || "").trim().toLowerCase();
    renderAudit(adminAuditEntries);
  });
  E("unlockBtn").addEventListener("click", async function () {
    var token = E("adminToken").value;
    if (!token) { setNotice("unlockMessage", T("dash.enterTheAdminKey"), "bad"); return; }
    setNotice("unlockMessage", T("dash.unlocking"), "");
    try {
      await apiPost("/__cc_purge/api/auth", { token: token });
      E("adminToken").value = "";
      adminLoaded = false;
      setNotice("unlockMessage", "", "");
      await load();
    } catch (error) { setNotice("unlockMessage", T("dash.unlockFailed") + error.message, "bad"); }
  });
  E("lockBtn").addEventListener("click", async function () {
    try { await apiPost("/__cc_purge/api/logout", {}); } catch (error) { /* cookie may already be expired */ }
    adminLoaded = false;
    setNotice("adminMessage", "", "");
    await load();
    setNotice("unlockMessage", T("dash.lockedBackToReadOnlyView"), "ok");
  });
  E("saveConfigBtn").addEventListener("click", async function () {
    if (saving) return;
    saving = true;
    try {
      var change = collectChangedConfig();
      if (!Object.keys(change.changed).length) {
        setNotice("adminMessage", T("dash.noChangesToSave"), "");
        return;
      }
      var result = await apiPost("/__cc_purge/api/config", { updates: change.changed, expectedMtimeMs: adminMtime });
      setNotice("adminMessage", T("dash.configSaved") + (result.backup ? T("dash.preWriteBackup") + result.backup : ""), "ok");
      adminMtime = result.mtimeMs;
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.saveFailed") + error.message, "bad"); }
    finally { saving = false; }
  });
  E("addRouteBtn").addEventListener("click", async function () {
    var name = String(E("newRouteName").value || "").trim();
    var upstream = String(E("newRouteUpstream").value || "").trim();
    var format = E("newRouteFormat").value || "anthropic";
    if (!name || !upstream) { setNotice("adminMessage", T("dash.route.addHint"), "bad"); return; }
    var spec = {};
    spec[name] = { upstream: upstream, format: format };
    try {
      await apiPost("/__cc_purge/api/relay", { addRoutes: spec });
      E("newRouteName").value = "";
      E("newRouteUpstream").value = "";
      setNotice("adminMessage", T("dash.route.added", { name: name }), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.relaySettingsFailed") + error.message, "bad"); }
  });
  E("saveRelayBtn").addEventListener("click", async function () {
    var payload = collectRelayForm();
    var current = (lastData && lastData.relay && lastData.relay.config && lastData.relay.config.routes) || [];
    var enabling = current.some(function (route) {
      var next = payload.routes[route.name];
      return !route.earlyRetry && next && next.earlyRetry && next.earlyRetry.enabled === true;
    });
    if (enabling && !window.confirm(T("dash.relay.confirmEarlyRetry"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/relay", payload);
      if (result && result.restartRequired) setNotice("adminMessage", T("dash.relay.savedRestartRequired"), "warn");
      else setNotice("adminMessage", T("dash.relay.savedHotReloaded"), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.relaySettingsFailed") + error.message, "bad"); }
  });
  E("createBackupBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/backup", {});
      setNotice("adminMessage", T("dash.backupCreated") + result.backup.id, "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.failedToCreateBackup") + error.message, "bad"); }
  });
  E("saveBackupPolicyBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/backup/policy", { keep: Number(E("backupKeep").value), autoPrune: E("backupAuto").checked });
      setNotice("adminMessage", T("dash.retentionPolicySavedKeepLast") + result.policy.keep + T("dash.autoPrune") + (result.policy.autoPrune ? "ON" : "OFF"), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.failedToSaveRetentionPolicy") + error.message, "bad"); }
  });
  E("pruneBackupsBtn").addEventListener("click", async function () {
    if (!window.confirm(T("dash.backup.confirmPrune"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/backup/prune", {});
      setNotice("adminMessage", T("dash.pruneDoneRemoved") + (result.removed ? result.removed.length : 0) + T("dash.oldBackups"), "ok");
      adminLoaded = false;
      await load();
    } catch (error) { setNotice("adminMessage", T("dash.pruneFailed") + error.message, "bad"); }
  });
  E("newSkillBtn").addEventListener("click", function () {
    skillEditingCreate = true;
    skillEditingFolder = null;
    skillEditingRaw = "";
    renderUserSkills(currentUserSkills());
    var input = E("skillNameInput");
    if (input) { input.focus(); input.select(); }
    var list = E("userSkillList");
    if (list && list.firstChild) list.firstChild.scrollIntoView({ block: "nearest" });
  });
  E("runDoctorBtn").addEventListener("click", async function () {
    setNotice("adminMessage", T("dash.runningRelayDoctor"), "");
    try {
      var result = await apiPost("/__cc_purge/api/relay/doctor", {});
      renderDoctor(result.report);
      setNotice("adminMessage", result.report && result.report.ok ? T("dash.relayDoctorPassed") : T("dash.doctor.foundIssues"), result.report && result.report.ok ? "ok" : "bad");
    } catch (error) { setNotice("adminMessage", T("dash.relayDoctorFailed") + error.message, "bad"); }
  });
  E("restartRelayBtn").addEventListener("click", async function () {
    if (!window.confirm(T("dash.restart.confirm"))) return;
    var oldPid = lastData && lastData.relay ? lastData.relay.pid : null;
    setNotice("adminMessage", T("dash.restart.requested"), "");
    try {
      await apiPost("/__cc_purge/api/relay/restart", {});
      await waitForRelayRestart(oldPid);
    } catch (error) { setNotice("adminMessage", T("dash.relayRestartFailed") + error.message, "bad"); }
  });
  E("enableCaptureBtn").addEventListener("click", async function () {
    var ttlSeconds = Number(E("captureTtl").value);
    var maxEntries = Number(E("captureMaxEntries").value);
    var maxBodyBytes = Number(E("captureMaxBodyBytes").value);
    if (!window.confirm(T("dash.capture.confirmEnable"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "enable", ttlSeconds: ttlSeconds, maxEntries: maxEntries, maxBodyBytes: maxBodyBytes });
      setNotice("adminMessage", T("dash.capture.enabledNotice"), "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", T("dash.failedToEnableCapture") + error.message, "bad"); }
  });
  E("disableCaptureBtn").addEventListener("click", async function () {
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "disable" });
      closeCaptureViewer();
      setNotice("adminMessage", T("dash.capture.disabledNotice"), "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", T("dash.failedToDisableCapture") + error.message, "bad"); }
  });
  E("clearCaptureBtn").addEventListener("click", async function () {
    if (!window.confirm(T("dash.clearAllCapturedRealRequests"))) return;
    try {
      var result = await apiPost("/__cc_purge/api/capture", { action: "clear" });
      closeCaptureViewer();
      setNotice("adminMessage", T("dash.capturedEntriesCleared"), "ok");
      renderCapture(result.capture);
    } catch (error) { setNotice("adminMessage", T("dash.failedToClearCapture") + error.message, "bad"); }
  });
  E("refreshCaptureBtn").addEventListener("click", load);
  installUpgrades();
  schedule();
  load();
})();
