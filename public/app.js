const $ = id => document.getElementById(id);
if (location.protocol === 'file:') location.replace('http://localhost:3081/');
let history = [];
try { history = JSON.parse(localStorage.getItem('qingqu-history') || '[]').filter(item => item && typeof item.video === 'string' && item.video.startsWith('https://') && typeof item.source === 'string' && item.source.startsWith('https://')).slice(0, 30); } catch { history = []; }
let localUrl;
function detectInput() {
  const text = $('share').value.replace(/\\([:./?&=~])/g, '$1');
  const link = text.match(/https?:\/\/[^\s<>"\u3400-\u9fff，。！）)]+/i)?.[0];
  const names = { douyin: '抖音', kuaishou: '快手', bilibili: 'B站', xiaohongshu: '小红书' };
  const hosts = { douyin: ['douyin.com', 'iesdouyin.com'], kuaishou: ['kuaishou.com', 'gifshow.com', 'chenzhongtech.com'], bilibili: ['bilibili.com', 'b23.tv'], xiaohongshu: ['xiaohongshu.com', 'xhslink.com'] };
  let platform;
  try {
    const host = new URL(link).hostname;
    platform = Object.keys(hosts).find(key => hosts[key].some(domain => host === domain || host.endsWith('.' + domain)));
  } catch { /* Wait until a complete URL is entered. */ }
  $('detected-platform').textContent = platform ? names[platform] : '';
  for (const chip of document.querySelectorAll('[data-platform]')) chip.classList.toggle('selected', chip.dataset.platform === platform);
}
function status(message, error = false) { $('status').textContent = message; $('status').classList.toggle('error', error); }
function persist() {
  try { localStorage.setItem('qingqu-history', JSON.stringify(history)); } catch { status('浏览器存储不可用，历史记录仅在本次打开期间保留。'); }
  renderHistory();
}
function tab(isHistory) {
  $('extract-panel').hidden = isHistory;
  $('history-panel').hidden = !isHistory;
  for (const [id, active] of [['extract-tab', !isHistory], ['history-tab', isHistory]]) {
    $(id).classList.toggle('active', active);
    $(id).setAttribute('aria-pressed', active);
  }
}
function showResult(item, local = false) {
  $('player').pause();
  $('result').hidden = false;
  $('video-title').textContent = item.title;
  $('player').src = item.preview || item.video;
  $('playback-error').hidden = true;
  $('download').href = item.download || item.video;
  $('download').textContent = local ? '保存视频 ↧' : '下载视频 ↧';
  if (local) $('download').setAttribute('download', item.title);
  else $('download').setAttribute('download', 'video.mp4');
  $('source').hidden = local;
  $('source').href = item.source || '#';
  document.querySelector('.result-heading span').textContent = local ? '本地预览' : '提取完成';
  $('result-meta').textContent = local ? '' : [item.platformName, item.quality, item.duration ? `${Math.round(item.duration)} 秒` : ''].filter(Boolean).join(' / ');
  $('result-hint').textContent = local ? '本地文件在当前设备预览。' : `${item.watermark || '请预览确认水印情况'}。保存前仍可在播放器中检查。`;
}
function renderHistory() {
  $('count').textContent = history.length;
  $('history-list').replaceChildren();
  if (!history.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = '还没有提取记录。成功提取的视频会出现在这里。'; $('history-list').append(p); }
  for (const item of history) {
    const button = document.createElement('button'); button.className = 'history-item';
    const title = document.createElement('strong'); title.textContent = item.title;
    const date = document.createElement('small'); date.textContent = new Date(item.createdAt).toLocaleString('zh-CN');
    if (item.platformName) date.textContent += ` / ${item.platformName}`;
    button.append(title, date);
    button.onclick = () => {
      tab(false);
      if ($('submit').disabled) return;
      $('share').value = item.source;
      detectInput();
      $('parse-form').requestSubmit();
    };
    $('history-list').append(button);
  }
}
$('extract-tab').onclick = () => tab(false);
$('history-tab').onclick = () => tab(true);
$('clear-history').onclick = () => { history = []; persist(); };
$('share').oninput = detectInput;
$('clear').onclick = () => { $('share').value = ''; detectInput(); $('share').focus(); };
$('paste').onclick = async () => {
  try { $('share').value = await navigator.clipboard.readText(); detectInput(); status('已粘贴，可以开始提取。'); }
  catch { status('浏览器未允许读取剪贴板，请在输入框中长按或按 Ctrl+V 粘贴。', true); $('share').focus(); }
};
$('parse-form').onsubmit = async event => {
  event.preventDefault();
  $('submit').disabled = true; $('submit').textContent = '正在提取…'; $('result').hidden = true; $('player').pause();
  status('正在打开分享链接，请稍候…');
  try {
    const response = await fetch('/api/parse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: $('share').value.trim() }), signal: AbortSignal.timeout(120000) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '提取失败，请稍后重试。');
    showResult(data); status(`${data.platformName || ''}视频播放源已提取，请预览后下载。`);
    history = [data, ...history.filter(item => item.source !== data.source)].slice(0, 30); persist();
  } catch (error) { status(error.name === 'TimeoutError' ? '提取超时，请稍后重试。' : error.message === 'Failed to fetch' ? '服务连接失败，请确认本地服务正在运行。' : error.message, true); }
  finally { $('submit').disabled = false; $('submit').textContent = '提取视频 ↗'; }
};
$('local-file').onchange = event => {
  const file = event.target.files[0];
  if (!file) return;
  if (!file.type.startsWith('video/')) return status('请选择视频文件。', true);
  if (localUrl) URL.revokeObjectURL(localUrl);
  localUrl = URL.createObjectURL(file);
  showResult({ title: file.name, video: localUrl }, true); status('视频已从设备载入。');
};
$('player').onerror = () => { $('playback-error').hidden = false; };
renderHistory();
