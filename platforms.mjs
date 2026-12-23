import { pageData } from './page-data.mjs';

export const platforms = {
  douyin: { name: '抖音', domains: ['douyin.com', 'iesdouyin.com'] },
  kuaishou: { name: '快手', domains: ['kuaishou.com', 'gifshow.com', 'chenzhongtech.com'] },
  bilibili: { name: 'B站', domains: ['bilibili.com', 'b23.tv'] },
  xiaohongshu: { name: '小红书', domains: ['xiaohongshu.com', 'xhslink.com'] }
};

export function detectPlatform(input) {
  const url = new URL(input);
  return Object.entries(platforms).find(([, platform]) => platform.domains.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain)))?.[0];
}

function xiaohongshuVideo(html, source) {
  const data = pageData(html, '__INITIAL_STATE__');
  const id = new URL(source).pathname.match(/\/(?:explore|item)\/([a-f\d]+)/i)?.[1];
  const map = data?.note?.noteDetailMap;
  const note = data?.noteData?.data?.noteData || map?.[id]?.note;
  if (!note) throw new Error('小红书页面未提供笔记数据，请使用 App 中复制的完整分享链接。');
  if (!note.video) throw new Error('这条小红书笔记没有可提取的视频。');
  if (note.video.media?.video?.drmType) throw new Error('这条笔记的播放资源暂不支持提取。');
  const key = note.video.consumer?.originVideoKey;
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_/-]+$/.test(key)) throw new Error('这条小红书笔记暂未提供可获取的无水印原片。');
  return {
    title: note.title || note.desc?.split('\n')[0] || '小红书视频',
    candidates: [`https://sns-video-bd.xhscdn.com/${key}`, `https://sns-video-hw.xhscdn.com/${key}`],
    quality: '原片',
    duration: note.video.capa?.duration,
    watermark: '已获取原片，请确认作者原有标记',
    referer: 'https://www.xiaohongshu.com/'
  };
}

function kuaishouVideo(html, source) {
  if (['/', '/new-reco'].includes(new URL(source).pathname)) {
    throw new Error('快手短链接跳转到了首页，请从作品分享菜单重新复制链接。');
  }
  const data = pageData(html, 'window.INIT_STATE') || pageData(html, 'window.__INITIAL_STATE__') || pageData(html, 'window.__APOLLO_STATE__');
  const sourceUrl = new URL(source);
  const photoId = sourceUrl.searchParams.get('shareObjectId') || sourceUrl.pathname.match(/\/(?:short-video|photo)\/([\w-]+)/)?.[1] || sourceUrl.searchParams.get('photoId');
  const matches = [];
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 15) return;
    if ((value.photoId || value.id) && (value.photoUrl || value.videoResource || value.mainMvUrls)) matches.push(value);
    for (const child of Object.values(value)) visit(child, depth + 1);
  };
  visit(data);
  const photo = matches.find(item => String(item.photoId || item.id) === photoId) || (matches.length === 1 ? matches[0] : undefined);
  const representations = photo?.videoResource?.h264?.adaptationSet?.flatMap(set => set.representation || []) || [];
  representations.sort((a, b) => (b.width * b.height) - (a.width * a.height));
  const candidates = [
    ...representations.map(item => item.url),
    ...(photo?.mainMvUrls || []).map(item => item.url),
    photo?.photoUrl
  ].filter(value => typeof value === 'string' && !/watermark|\/playwm\//i.test(value));
  if (!candidates.length) throw new Error('快手页面未提供可用的原始播放源，可能需要登录或链接已失效。');
  return { title: photo.caption || '快手视频', candidates, watermark: '平台播放源，请预览确认水印情况', referer: 'https://www.kuaishou.com/' };
}

async function bilibiliVideo(html, source) {
  const initial = pageData(html, '__INITIAL_STATE__');
  const data = initial?.videoData;
  if (!data?.bvid) throw new Error('B站页面未提供作品信息，请使用公开视频链接。');
  const requestedPage = new URL(source).searchParams.get('p');
  const pageNumber = requestedPage === null ? 1 : Number(requestedPage);
  const part = data.pages?.find(item => item.page === pageNumber);
  if (!part) throw new Error('B站链接中的分P编号不存在。');
  const params = new URLSearchParams({ bvid: data.bvid, cid: String(part.cid), qn: '64', fnval: '1', fourk: '0' });
  const response = await fetch(`https://api.bilibili.com/x/player/playurl?${params}`, {
    signal: AbortSignal.timeout(12000), redirect: 'error',
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.bilibili.com/' }
  });
  if (!response.ok) throw new Error(`B站播放服务暂不可用（${response.status}）。`);
  const result = await response.json();
  if (result.code !== 0) throw new Error('B站未提供公开可下载的播放资源，可能存在登录或观看权限限制。');
  if (result.data?.is_preview) throw new Error('这条B站作品仅提供试看，暂不支持完整提取。');
  const segments = result.data?.durl;
  if (segments?.length !== 1 || !String(result.data?.format).startsWith('mp4')) {
    throw new Error('这条B站作品暂未提供完整的单文件 MP4，当前版本无法合并该播放格式。');
  }
  return {
    title: data.pages.length > 1 ? `${data.title} · P${pageNumber} ${part.part}` : data.title,
    candidates: [segments[0].url, ...(segments[0].backup_url || [])],
    quality: result.data.accept_description?.[result.data.accept_quality?.indexOf(result.data.quality)] || 'MP4',
    duration: result.data.timelength / 1000,
    watermark: 'B站播放源可能包含已写入画面的投稿水印，当前无法保证无水印',
    referer: 'https://www.bilibili.com/'
  };
}

export async function extractPlatform(platform, html, source) {
  switch (platform) {
    case 'kuaishou': return kuaishouVideo(html, source);
    case 'xiaohongshu': return xiaohongshuVideo(html, source);
    case 'bilibili': return bilibiliVideo(html, source);
    default: throw new Error('暂不支持这个平台。');
  }
}
