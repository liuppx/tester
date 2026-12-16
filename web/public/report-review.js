// Loaded by the control service for administrators, including on archived reports.
const match = location.pathname.match(/^\/(?:report|api\/reports\/files)\/(?:projects\/([a-z0-9_-]+)\/)?runs\/([^/]+)\/full(\.en)?\.html$/);
const root = document.getElementById('root');
if (match && root) installReview(root, match);

function installReview(root, [, project = '', stamp, english]) {
  const t = (zh, en) => english ? en : zh;
  const run = decodeURIComponent(stamp);
  const endpoint = '/api/v1/admin/report-screenshots';
  const style = document.createElement('link');
  style.rel = 'stylesheet';
  style.href = '/report-review.css';
  document.head.append(style);

  const dialog = document.createElement('dialog');
  dialog.className = 'tester-review';
  dialog.setAttribute('aria-labelledby', 'review-title');
  dialog.innerHTML = `
    <header>
      <div><h2 id="review-title">${t('截图审核', 'Screenshot review')}</h2>
        <small></small></div>
      <strong></strong>
      <button class="close" aria-label="${t('关闭', 'Close')}">×</button>
    </header>
    <div class="tools">
      <button class="compare"></button>
      <span class="count"></span>
      <button class="undo">${t('撤销上一步', 'Undo')}</button>
      <button class="clear">${t('清空新增', 'Clear new')}</button>
    </div>
    <div class="stage"><canvas hidden></canvas><span role="status"></span></div>
    <footer>
      <p aria-live="polite"></p>
      <div class="actions">
        <button class="revoke">${t('撤销分享', 'Revoke access')}</button>
        <button class="cancel">${t('取消', 'Cancel')}</button>
        <button class="publish"></button>
      </div>
    </footer>`;
  document.body.append(dialog);
  const el = selector => dialog.querySelector(selector);
  const canvas = el('canvas');
  const ctx = canvas.getContext('2d');
  const status = el('[role=status]');
  const note = el('p');
  const publish = el('.publish');
  const revoke = el('.revoke');
  const compare = el('.compare');
  const openButtons = new WeakMap();
  const names = new WeakMap();
  const sharedLabel = t('已分享', 'Shared');
  const privateLabel = t('仅管理员', 'Admin only');
  const reviewLabel = t('审核截图', 'Review screenshot');
  let item, state, csrf, base, original, comparing, saving, drag, regions, controller;

  function attach() {
    for (const image of root.querySelectorAll('img[src]')) {
      const url = new URL(image.src);
      const prefix = new URL('data/', location.href);
      if (url.origin !== prefix.origin || !url.pathname.startsWith(prefix.pathname)) continue;
      const name = url.pathname.slice(prefix.pathname.length);
      if (!/^[a-f0-9]{40}\.(png|jpe?g|webp)$/.test(name)) continue;
      if (names.get(image) === name && openButtons.get(image)?.isConnected) continue;
      openButtons.get(image)?.remove();
      const button = document.createElement('button');
      button.className = 'tester-review-open';
      button.textContent = reviewLabel;
      button.onclick = () => openReview(name);
      (image.closest('a') || image).after(button);
      names.set(image, name);
      openButtons.set(image, button);
    }
  }
  new MutationObserver(attach).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  attach();

  async function request(url, options = {}) {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal, ...options });
    if (!response.ok) {
      if (response.status === 409) throw new Error(t('其他管理员已更新此图，请关闭后重新审核。', 'This image changed. Close and reopen to review it.'));
      if ([401, 403].includes(response.status)) throw new Error(t('请重新以管理员身份登录。', 'Please sign in again as an administrator.'));
      if (response.status === 404) throw new Error(t('未找到截图归档。', 'Archived screenshot unavailable.'));
      throw new Error(t('无法处理截图，请刷新后重试。', 'Could not process the screenshot. Refresh and retry.'));
    }
    return response;
  }

  async function getImage(view) {
    const response = await request(endpoint + '?' + new URLSearchParams({ ...item, view }));
    return createImageBitmap(await response.blob());
  }

  function paint(box) {
    if (!base) return;
    ctx.drawImage(comparing ? original : base, 0, 0);
    if (comparing) return;
    ctx.fillStyle = '#172337';
    for (const r of box ? [...regions, box] : regions) ctx.fillRect(r.x, r.y, r.width, r.height);
  }

  function update() {
    const shared = state?.shared;
    el('strong').textContent = state ? (shared ? sharedLabel : privateLabel) : '';
    el('strong').classList.toggle('shared', !!shared);
    el('.tools').hidden = !base;
    canvas.hidden = !base;
    canvas.classList.toggle('readonly', comparing);
    el('.count').textContent = t(`新增遮挡 ${regions.length}`, `${regions.length} new masks`);
    el('.undo').disabled = el('.clear').disabled = !regions.length || comparing || saving;
    compare.hidden = !shared || !state.original;
    compare.disabled = saving;
    compare.textContent = comparing ? t('返回编辑', 'Back to edit') : t('查看原图', 'View original');
    publish.disabled = !base || comparing || saving || !!drag || (shared && !regions.length);
    publish.textContent = shared ? t('更新分享', 'Update copy') : t('确认分享', 'Share screenshot');
    revoke.hidden = !shared;
    revoke.disabled = saving || comparing;
    el('.close').disabled = el('.cancel').disabled = saving;
    note.textContent = !base ? '' : comparing
      ? t('正在查看私有原图，返回编辑后继续遮挡。', 'Private original. Return to edit to add masks.')
      : shared
        ? t('拖动框选新增遮挡。已发布的遮挡会保留，如需重做请先撤销分享。', 'Drag to add masks. Existing masks stay in place. Revoke access first to start over.')
        : t('拖动框选敏感信息。请检查助记词、二维码和账号，确认后再分享。', 'Drag to cover sensitive details. Check for recovery phrases, QR codes and accounts before sharing.');
  }

  async function openReview(name) {
    controller = new AbortController();
    const { signal } = controller;
    item = { run, project, name };
    regions = [];
    comparing = saving = false;
    state = base = original = drag = null;
    status.textContent = t('正在加载截图…', 'Loading screenshot…');
    el('small').textContent = (project || t('全量', 'Full run')) + ' / ' + run;
    update();
    dialog.showModal();
    try {
      const [auth, info] = await Promise.all([
        request('/api/auth/status').then(r => r.json()),
        request(endpoint + '?' + new URLSearchParams(item)).then(r => r.json()),
      ]);
      if (signal.aborted) return;
      csrf = auth.csrf;
      state = info;
      update();
      const pixels = await getImage(state.shared ? 'shared' : 'original');
      if (signal.aborted) return pixels.close();
      base = pixels;
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      status.textContent = '';
      update();
      paint();
    } catch (error) {
      if (!signal.aborted) status.textContent = error.message;
    }
  }

  compare.onclick = async () => {
    const { signal } = controller;
    compare.disabled = true;
    try {
      if (!original) {
        const pixels = await getImage('original');
        if (signal.aborted) return pixels.close();
        original = pixels;
      }
      comparing = !comparing;
      update();
      paint();
    } catch (error) {
      if (!signal.aborted) {
        compare.disabled = false;
        note.textContent = error.message;
      }
    }
  };

  function point(event) {
    const rect = canvas.getBoundingClientRect();
    const scale = (n, size, display) => Math.max(0, Math.min(size, n * size / display));
    return [scale(event.clientX - rect.left, canvas.width, rect.width),
      scale(event.clientY - rect.top, canvas.height, rect.height)];
  }

  canvas.onpointerdown = event => {
    if (saving || comparing || drag || event.button !== 0) return;
    if (regions.length >= 64) {
      note.textContent = t('每次最多新增 64 处遮挡。', 'Up to 64 masks per edit.');
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, start: point(event) };
    publish.disabled = true;
  };
  canvas.onpointermove = canvas.onpointerup = event => {
    if (drag?.id !== event.pointerId) return;
    const [a, b] = drag.start;
    const [c, d] = point(event);
    const x = Math.floor(Math.min(a, c));
    const y = Math.floor(Math.min(b, d));
    const width = Math.ceil(Math.max(a, c)) - x;
    const height = Math.ceil(Math.max(b, d)) - y;
    const box = width && height && a !== c && b !== d ? { x, y, width, height } : null;
    if (event.type === 'pointermove') return paint(box);
    if (box) regions.push(box);
    drag = null;
    paint();
    update();
  };
  canvas.onlostpointercapture = () => {
    if (drag) { drag = null; paint(); update(); }
  };
  el('.undo').onclick = () => { regions.pop(); paint(); update(); };
  el('.clear').onclick = () => { regions = []; paint(); update(); };

  async function submit(action) {
    const removing = action === 'revoke';
    const warning = removing
      ? t('撤销后，成员与分享访客将无法再次加载这张图。已下载的副本无法收回。', 'Members and guests will lose access. Downloaded copies cannot be recalled.')
      : regions.length
        ? t('确认所有敏感信息均已遮挡？成员和分享访客将看到当前预览。', 'Are all sensitive details covered? Members and guests will see this preview.')
        : t('未添加遮挡。确认原图不含敏感信息并允许成员和分享访客查看？', 'No masks added. Confirm the original is safe to show to members and guests.');
    if (!confirm(warning + '\n' + t('本批次内引用此图的用例将同步更新。', 'This affects every reference in this run.'))) return;
    saving = true;
    update();
    try {
      const response = await request(endpoint + ':' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Tester-CSRF': csrf },
        body: JSON.stringify({ ...item, revision: state.revision, ...(!removing && { regions }) }),
      });
      const result = await response.json();
      for (const image of root.querySelectorAll('img')) {
        if (names.get(image) !== item.name) continue;
        const url = new URL(image.src);
        url.searchParams.set('review', result.revision);
        image.src = url.href;
        openButtons.get(image).textContent = (result.shared ? sharedLabel : privateLabel) + ' · ' + reviewLabel;
      }
      dialog.close();
    } catch (error) {
      saving = false;
      update();
      note.textContent = error.message;
    }
  }
  publish.onclick = () => submit('publish');
  revoke.onclick = () => submit('revoke');
  el('.cancel').onclick = el('.close').onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => {
    controller.abort();
    base?.close();
    original?.close();
    canvas.width = 0;
    csrf = '';
  };
}
