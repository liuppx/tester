import { enhanceSelect } from './select.js';

const list = document.querySelector('#report-list');
const message = document.querySelector('#page-message');
const search = document.querySelector('#search');
const projectFilter = document.querySelector('#project-filter');
const statusFilter = document.querySelector('#status-filter');
const projectSelect = enhanceSelect(projectFilter);
const statusSelect = enhanceSelect(statusFilter);
const resetButton = document.querySelector('#reset-filters');

let reports = [];

const projectNames = {
  __full__: '全量测试',
  book: 'Book',
  chat: 'Chat',
  knowledge: 'Knowledge',
  marketplace: 'Marketplace',
  node: 'Node',
  orchestrator: 'Orchestrator',
  project: 'Project',
  router: 'Router',
  social: 'Social',
  wallet: 'Wallet',
  warehouse: 'Warehouse',
};

const statusNames = {
  passed: '通过',
  failed: '失败',
  deploy_or_runner_failed: '运行异常',
  runner_failed: '运行异常',
  blocked: '未执行',
};

function projectName(value) {
  return projectNames[value] || value || '未知项目';
}

function statusKind(item) {
  const value = item.status;
  if (value === 'passed' && Number(item.skipped) > 0) return 'other';
  if (value === 'passed') return 'passed';
  if (value === 'failed') return 'failed';
  return 'other';
}

function statusName(value) {
  return statusNames[value] || '其他结果';
}

function formatDate(value) {
  if (!value) return '时间未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function updateSummary() {
  const passed = reports.filter((item) => statusKind(item) === 'passed').length;
  const failed = reports.filter((item) => statusKind(item) === 'failed').length;
  const other = reports.filter((item) => statusKind(item) === 'other').length;
  document.querySelector('#total-count').textContent = String(reports.length);
  document.querySelector('#passed-count').textContent = String(passed);
  document.querySelector('#failed-count').textContent = String(failed);
  document.querySelector('#other-count').textContent = String(other);
  document.querySelector('#updated-at').textContent =
    `更新于 ${formatDate(new Date().toISOString())}`;
}

function populateProjects() {
  const options = [...new Set(reports.map((item) => item.project))].sort((left, right) =>
    projectName(left).localeCompare(projectName(right), 'zh-CN'),
  );

  for (const project of options) {
    const option = document.createElement('option');
    option.value = project;
    option.textContent = projectName(project);
    projectFilter.append(option);
  }
}

function addCount(parent, label, count, className) {
  const item = document.createElement('span');
  item.className = className;
  item.textContent = `${label} ${Number(count || 0)}`;
  parent.append(item);
}

const replay = document.querySelector('#replay');
const video = document.querySelector('#replay-video');
const replayError = document.querySelector('#replay-error');
const replayEnd = document.querySelector('#replay-end');
const speeds = replay.querySelectorAll('[data-speed]');

function setSpeed(speed) {
  video.defaultPlaybackRate = speed;
  video.playbackRate = speed;
  speeds.forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.speed) === speed)));
}
speeds.forEach(button => button.addEventListener('click', () => setSpeed(Number(button.dataset.speed))));
video.addEventListener('ratechange', () => {
  speeds.forEach(button => button.setAttribute('aria-pressed', String(Number(button.dataset.speed) === video.playbackRate)));
});
video.addEventListener('error', () => {
  if (!video.hasAttribute('src')) return;
  replayError.hidden = false;
  replayEnd.disabled = true;
});
video.addEventListener('durationchange', () => {
  replayEnd.disabled = !Number.isFinite(video.duration) || video.duration <= 0;
});
replayEnd.addEventListener('click', () => {
  if (!Number.isFinite(video.duration)) return;
  video.currentTime = Math.max(0, video.duration - 2);
  video.play().catch(() => {});
});
replay.addEventListener('close', () => {
  video.pause();
  video.removeAttribute('src');
  video.load();
});

function openReplay(item) {
  const clips = document.querySelector('#replay-list');
  clips.replaceChildren();
  document.querySelector('#replay-run').textContent = projectName(item.project) + ' · ' + item.run;
  setSpeed(1);
  for (const clip of item.videos) {
    if (typeof clip.url !== 'string' || !clip.url.startsWith('/api/reports/videos/')) continue;
    const button = document.createElement('button');
    button.type = 'button';
    const meta = document.createElement('span');
    meta.textContent = clip.case_id + ' · ' + (clip.retry ? '重试 ' + clip.retry : '首次执行');
    button.append(meta, clip.label);
    button.addEventListener('click', () => {
      for (const other of clips.children) other.setAttribute('aria-current', String(other === button));
      replayError.hidden = true;
      replayEnd.disabled = true;
      video.setAttribute('aria-label', meta.textContent + ' · ' + clip.label);
      video.src = clip.url;
      video.play().catch(() => {});
    });
    clips.append(button);
  }
  if (clips.firstElementChild) {
    replay.showModal();
    clips.firstElementChild.click();
  }
}

function renderReport(item) {
  const row = document.createElement('article');
  row.className = 'report-row';

  const project = document.createElement('div');
  project.className = 'report-project';
  const title = document.createElement('strong');
  title.textContent = projectName(item.project);
  const run = document.createElement('span');
  run.textContent = `运行 ${item.run || '未知'}`;
  project.append(title, run);

  const time = document.createElement('time');
  time.className = 'run-time';
  time.dateTime = item.finished_at || item.started_at || '';
  time.textContent = formatDate(item.finished_at || item.started_at);

  const counts = document.createElement('div');
  counts.className = 'result-counts';
  addCount(counts, '通过', item.passed, 'passed');
  addCount(counts, '失败', item.failed, 'failed');
  addCount(counts, '跳过', item.skipped, 'skipped');

  const state = document.createElement('span');
  const kind = statusKind(item);
  state.className = `result-state result-state-${kind}`;
  state.textContent = item.status === 'passed' && kind === 'other' ? '有跳过项' : statusName(item.status);

  row.append(project, time, counts, state);
  if (typeof item.report === 'string' && item.report.startsWith('/report/')) {
    const link = document.createElement('a');
    link.className = 'button button-secondary report-open';
    const returnTo = `${window.location.pathname}${window.location.search}`;
    const reportUrl = new URL(item.report, window.location.origin);
    reportUrl.searchParams.set('from', returnTo);
    link.href = `${reportUrl.pathname}${reportUrl.search}${reportUrl.hash}`;
    link.textContent = '打开报告';
    const actions = document.createElement('div');
    actions.className = 'report-actions';
    const stats = item.screenshots;
    if (stats && (stats.total || stats.missed)) {
      const shots = document.createElement('a');
      shots.className = 'report-shots';
      reportUrl.hash = 'screenshots';
      shots.href = reportUrl.pathname + reportUrl.search + reportUrl.hash;
      const restricted = stats.total - stats.shared;
      const note = [
        stats.cases + ' 条用例',
        stats.shared + ' 张可分享',
        restricted && restricted + ' 张受限',
        stats.missed && stats.missed + ' 次采集失败',
      ].filter(Boolean).join(' · ');
      shots.title = note;
      shots.setAttribute('aria-label', '查看截图，' + note);
      shots.textContent = stats.total ? '截图 ' + stats.total : '采集失败';
      if (restricted) shots.textContent += ' · 受限 ' + restricted;
      actions.append(shots);
    } else {
      const status = document.createElement('span');
      status.className = 'report-shots empty';
      status.textContent = stats ? '未采集' : '历史报告';
      status.title = stats ? '本批次未采集截图' : '此批次尚无截图索引，可在详细报告中查看附件';
      actions.append(status);
    }
    if (Array.isArray(item.videos) && item.videos.length) {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'report-video';
      play.textContent = '录像 ' + item.videos.length;
      play.setAttribute('aria-label', '查看失败录像，共 ' + item.videos.length + ' 段');
      play.addEventListener('click', () => openReplay(item));
      actions.append(play);
    }
    actions.append(link);
    row.append(actions);
  }
  return row;
}

function render() {
  const query = search.value.trim().toLocaleLowerCase('zh-CN');
  const project = projectFilter.value;
  const status = statusFilter.value;
  const visibleReports = reports.filter((item) => {
    const matchesProject = !project || item.project === project;
    const matchesStatus = !status || statusKind(item) === status;
    const searchable = `${projectName(item.project)} ${item.project} ${item.run} ${formatDate(item.finished_at)}`;
    const matchesQuery = !query || searchable.toLocaleLowerCase('zh-CN').includes(query);
    return matchesProject && matchesStatus && matchesQuery;
  });

  list.replaceChildren();
  visibleReports.forEach((item) => list.append(renderReport(item)));
  document.querySelector('#result-count').textContent =
    `显示 ${visibleReports.length} / ${reports.length} 份报告`;
  resetButton.hidden = !project && !status && !query;

  if (visibleReports.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const heading = document.createElement('strong');
    heading.textContent = reports.length ? '没有符合条件的报告' : '还没有测试报告';
    const explanation = document.createElement('span');
    explanation.textContent = reports.length
      ? '调整项目、结果或搜索词后再试。'
      : '运行一次测试后，报告会出现在这里。';
    empty.append(heading, explanation);
    list.append(empty);
  }
}

function showMessage(text, needsLogin = false) {
  message.replaceChildren();
  message.hidden = false;
  message.append(document.createTextNode(text));
  if (needsLogin) {
    message.append(document.createTextNode(' '));
    const link = document.createElement('a');
    link.href = '/';
    link.textContent = '返回 Tester 登录';
    message.append(link);
  }
}

async function loadReports() {
  try {
    const response = await fetch('/api/reports', { cache: 'no-store' });
    if (response.status === 401) {
      showMessage('登录后才能查看测试报告。', true);
      document.querySelector('#result-count').textContent = '需要钱包身份登录';
      return;
    }
    if (!response.ok) throw new Error('报告列表暂时无法读取，请稍后重试。');

    const payload = await response.json();
    reports = Array.isArray(payload.reports) ? payload.reports : [];
    updateSummary();
    populateProjects();
    const params = new URLSearchParams(window.location.search);
    search.value = params.get('search') || '';
    projectFilter.value = params.get('project') || '';
    statusFilter.value = params.get('status') || '';
    projectSelect.refresh();
    statusSelect.refresh();
    render();
  } catch {
    showMessage('报告列表暂时无法读取，请检查 Tester 服务后重试。');
    document.querySelector('#result-count').textContent = '报告加载失败';
  }
}

function preserveFilters() {
  const params = new URLSearchParams();
  if (search.value.trim()) params.set('search', search.value.trim());
  if (projectFilter.value) params.set('project', projectFilter.value);
  if (statusFilter.value) params.set('status', statusFilter.value);
  const query = params.toString();
  window.history.replaceState(null, '', query ? `${window.location.pathname}?${query}` : window.location.pathname);
}

function applyFilters() {
  // Each report link captures the current URL for the return trip.
  preserveFilters();
  render();
}

search.addEventListener('input', applyFilters);
projectFilter.addEventListener('change', applyFilters);
statusFilter.addEventListener('change', applyFilters);
resetButton.addEventListener('click', () => {
  search.value = '';
  projectFilter.value = '';
  statusFilter.value = '';
  projectSelect.refresh();
  statusSelect.refresh();
  applyFilters();
  search.focus();
});
document.querySelector('#filters').addEventListener('submit', (event) => event.preventDefault());

loadReports();
