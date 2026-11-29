// First run (0.9): pick Local (a folder, or downloads) or Server. ?reconnect=1: renew folder access.
(async function () {
  const $ = (id) => document.getElementById(id);
  if (typeof oclApplyTheme === 'function') oclApplyTheme(undefined, 'options');
  const params = new URLSearchParams(location.search);
  const s = await oclSettings();
  $('serverUrl').value = s.serverUrl || '';
  $('token').value = s.token || '';
  const canPick = oclLocalCanPickFolder();
  $('pickWrap').hidden = !canPick;
  $('noPick').hidden = canPick;
  if (oclIsAndroid()) {
    // 0.10: Android never asks for a folder: clips are downloaded where Syncthing (or any sync app) can pick them up
    $('noPick').textContent = 'On Android each clip is saved as its own .org file in Downloads/org-clips/: point Syncthing at that folder. Open any page, tap the floating 📖 button, then 📋 to choose the template and clip.';
    $('useDownloads').classList.add('primary');
  }

  const finish = async (text) => {
    await chrome.storage.local.remove(['templates', 'tagSuggestions']);
    $('welcome').hidden = true;
    $('reconnect').hidden = true;
    $('done').hidden = false;
    $('doneText').textContent = text;
    chrome.runtime.sendMessage({ type: 'queue', action: 'flush' }).catch(() => {});
  };

  $('pick').onclick = async () => {
    try {
      const h = await showDirectoryPicker({ id: 'org-clipper', mode: 'readwrite' });
      await oclLocalSetFolder(h);
      try { await oclLocalRequestPermission(h); } catch (_) { /* already granted this session */ }
      await oclSaveSettings({ mode: 'local', localWriter: 'auto' });
      finish(`Local mode: clips are written to “${h.name}”. Templates (Options → Local templates) decide the file: articles get their own file in clips/, bookmarks go under “Bookmarks” in clips.org. ` + (typeof OCL_LOCAL_PERSIST_HINT === 'string' ? OCL_LOCAL_PERSIST_HINT : ''));
    } catch (e) {
      if (e && e.name !== 'AbortError') alert('Could not use that folder: ' + ((e && e.message) || e));
    }
  };
  $('useDownloads').onclick = async () => {
    await oclSaveSettings({ mode: 'local', localWriter: canPick || oclIsAndroid() ? 'downloads' : 'auto' });
    finish(`Local mode: each clip is downloaded as its own .org file into Downloads/${oclLocalDownloadsDir(await oclSettings())}/. ${canPick ? 'You can still pick a folder later in Options.' : 'Options → Local mode lets you choose the subfolder (for example org/inbox) so Syncthing can pick the clips up.'}`);
  };
  $('useServer').onclick = async () => {
    const url = $('serverUrl').value.trim().replace(/\/+$/, '');
    const token = $('token').value.trim();
    const out = $('serverResult');
    if (!url || !token) { out.className = 'err'; out.textContent = 'Both the URL and the token are needed'; return; }
    out.className = ''; out.textContent = 'Testing…';
    const acc = await oclServerAccess(url, { request: true });   // straight from the click
    if (!acc.ok) { out.className = 'err'; out.textContent = '✗ ' + acc.error; return; }
    if (!acc.granted) { out.className = 'err'; out.textContent = '✗ ' + (acc.error || 'The browser was not given access to ' + acc.info.origin); return; }
    const res = await oclServerFetch('/templates', { timeoutMs: 8000 }, { serverUrl: acc.info.url, token });
    if (!res || !res.ok) { out.className = 'err'; out.textContent = '✗ ' + ((res && res.error) || 'no answer'); return; }
    await oclSaveSettings({ mode: 'server', serverUrl: acc.info.url, token });
    finish(`Server mode: ${res.templates.length} template(s) from Emacs. Clips go through the receiver at ${url}.`);
  };
  $('openOptions').onclick = () => chrome.runtime.openOptionsPage();

  if (params.get('reconnect')) {
    const h = await oclLocalGetFolder();
    $('welcome').hidden = true;
    $('reconnect').hidden = false;
    $('reName').textContent = h ? h.name : '(no folder)';
    $('reconnectBtn').disabled = !h;
    $('reconnectBtn').onclick = async () => {
      try {
        const p = await oclLocalRequestPermission(h);
        if (p !== 'granted') { $('reResult').className = 'hint err'; $('reResult').textContent = p === 'missing' ? 'That folder no longer exists or was moved. Go to Options → Local mode and choose a folder again.' : 'The browser did not allow access.'; return; }
        await finish(`Reconnected to “${h.name}”. Waiting clips are being filed. ` + (typeof OCL_LOCAL_PERSIST_HINT === 'string' ? OCL_LOCAL_PERSIST_HINT : ''));
        setTimeout(() => { try { window.close(); } catch (_) { /* a tab the user opened */ } }, 2500);
      } catch (e) { $('reResult').className = 'hint err'; $('reResult').textContent = (e && e.message) || String(e); }
    };
  }
})();
