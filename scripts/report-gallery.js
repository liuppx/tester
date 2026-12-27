// Embedded in the immutable batch report. Only load the selected image on demand.
(() => {
  const dialog = document.getElementById('gallery');
  const title = document.getElementById('gallery-title');
  const counter = document.getElementById('gallery-counter');
  const viewer = document.getElementById('gallery-view');
  const steps = document.getElementById('gallery-steps');
  const previous = document.getElementById('gallery-prev');
  const next = document.getElementById('gallery-next');
  const filter = document.getElementById('shots-only');
  const projects = Array.from(document.querySelectorAll('details.project'));
  const prefix = /\/runs\/[^/]+\/index\.html$/.test(location.pathname)
    ? '' : 'runs/' + dialog.dataset.run + '/';
  let items = [];
  let index = 0;
  let beforeFilter;

  function choose(position) {
    if (position < 0 || position >= items.length) return;
    index = position;
    const item = items[index];
    previous.disabled = index === 0;
    next.disabled = index === items.length - 1;
    counter.textContent = (index + 1) + ' / ' + items.length;
    for (const [i, step] of Array.from(steps.children).entries()) {
      step.setAttribute('aria-current', String(i === index));
    }
    steps.children[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (!item.path) {
      viewer.textContent = '此步骤截图采集失败，业务断言结果仍保留。';
      return;
    }
    const image = new Image();
    image.alt = item.label;
    image.onerror = () => {
      if (image.parentElement !== viewer) return;
      viewer.textContent = item.shared
        ? '图片暂不可用，请检查会话和附件是否仍有效。'
        : '此图受限，请由管理员登录报告中心查看。分享链接无法访问私有截图。';
    };
    viewer.replaceChildren(image);
    image.src = prefix + item.path;
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('button.shots');
    if (!button) return;
    title.textContent = button.closest('li').querySelector('.case-name').textContent;
    items = JSON.parse(button.dataset.shots);
    steps.replaceChildren();
    items.forEach((item, i) => {
      const step = document.createElement('button');
      step.type = 'button';
      const meta = document.createElement('span');
      const attempt = item.attempt === 1 ? '首次执行' : '重试 ' + (item.attempt - 1);
      const status = !item.path ? '采集失败' : item.shared ? '可分享' : '受限';
      meta.textContent = String(i + 1).padStart(2, '0') + ' · ' + attempt + ' · ' + status;
      step.append(meta, item.label);
      step.addEventListener('click', () => choose(i));
      steps.append(step);
    });
    dialog.showModal();
    choose(0);
  });
  previous.onclick = () => choose(index - 1);
  next.onclick = () => choose(index + 1);
  dialog.onkeydown = event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      choose(index + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  };
  dialog.onclose = () => viewer.replaceChildren();

  function filterRows() {
    if (filter.checked) beforeFilter = projects.map(project => project.open);
    projects.forEach((project, i) => {
      project.hidden = filter.checked && !project.querySelector('.shots');
      project.open = filter.checked ? !project.hidden : Boolean(beforeFilter?.[i]);
      project.querySelectorAll('.cases li').forEach(row => {
        row.hidden = filter.checked && !row.querySelector('.shots');
      });
    });
  }
  filter.onchange = filterRows;
  if (location.hash === '#screenshots' && !filter.disabled) {
    filter.checked = true;
    filterRows();
  }
})();
