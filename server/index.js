const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const { writeFileAtomic } = require('./persistence');
const {
  SUBSCRIBE_STATUS_PHRASES,
  appendGroupVerificationAudit,
  buildSquadFullMessage,
  captureDepartedSquadSnapshots,
  clearGroupScopedData,
  finalizeSquadHistoryRecord,
  getBeijingMonth,
  getMemberMonthlyStats,
  getSquadJoinSeatError,
  getSquadTitleLength,
  getTodayRiderCount,
  incrementMemberMonthlyStat,
  isNearbyRecruitingSquad,
  isProtectedSquadLeader,
  isRankedSquad,
  isValidGroupVerification,
  normalizeMemberStatsData,
  normalizeSquadCapacity,
  normalizeGroupVerificationAudits,
  normalizeSquadHistoryData,
  syncSquadHistoryRecord,
  shouldNotifySquadFull
} = require('./rules');
const {
  addSubscriptionGrants,
  consumeSubscriptionGrant,
  hasSubscriptionGrant
} = require('./subscription-grants');

const PORT = Number(process.env.PORT || 3000);
const PROXY_TARGET = process.env.PROXY_TARGET;
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const ENV_FILE = '/etc/gangwa/gangwa.env';
const MAX_BODY_SIZE = 16 * 1024;
const TOKEN_TTL = 30 * 24 * 60 * 60 * 1000;
const GROUP_VERIFY_TTL = 30 * 24 * 60 * 60 * 1000;
const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const SUBSCRIBE_TEMPLATE_IDS = {
  squadMemberChanged: 'lsmPbz6F-1use0Ej3i5rFucq75PZhWNhJKb2AQdxES0',
  squadStatusChanged: 'm_8t4Gz308eRqgkBF0u1voEpiFkFbgsavi2skoL_FDg'
};
const SUBSCRIBE_TEMPLATE_ID_SET = new Set(Object.values(SUBSCRIBE_TEMPLATE_IDS));
const SQUAD_TAGS = ['接受分差', '不接受分差', '排位车', '匹配车', '晨练车', '必须准时', '不满散车'];
const SQUAD_TAG_SET = new Set(SQUAD_TAGS);
const SQUAD_RETENTION_MS = 12 * 60 * 60 * 1000;
const DEPART_REMINDER_BEFORE_MS = 15 * 60 * 1000;
const DEPART_REMINDER_RETRY_INTERVAL_MS = 60 * 1000;
const DEPART_REMINDER_MAX_ATTEMPTS = 3;
const WECHAT_REQUEST_TIMEOUT_MS = 10 * 1000;

const loadEnvFile = () => {
  try {
    if (!fs.existsSync(ENV_FILE)) return;
    fs.readFileSync(ENV_FILE, 'utf8').split('\n').forEach((line) => {
      const next = line.trim();
      if (!next || next.startsWith('#')) return;
      const index = next.indexOf('=');
      if (index <= 0) return;
      const key = next.slice(0, index).trim();
      const value = next.slice(index + 1).trim();
      if (!process.env[key]) process.env[key] = value;
    });
  } catch (error) {
    if (error.code !== 'EACCES') throw error;
  }
};

loadEnvFile();

if (PROXY_TARGET) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('生产环境禁止启用 PROXY_TARGET 代理模式');
  }

  const proxyBaseUrl = new URL(PROXY_TARGET);
  if (!['http:', 'https:'].includes(proxyBaseUrl.protocol)) {
    throw new Error('PROXY_TARGET 仅支持 http 或 https');
  }

  const proxyServer = http.createServer((req, res) => {
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: '代理请求地址格式错误' }));
      return;
    }
    const targetUrl = new URL(req.url, proxyBaseUrl);
    if (targetUrl.origin !== proxyBaseUrl.origin) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: '代理请求目标不允许' }));
      return;
    }
    const { authorization, cookie, ...proxyHeaders } = req.headers;
    const transport = targetUrl.protocol === 'https:' ? https : http;
    const proxyReq = transport.request(targetUrl, { method: req.method, headers: proxyHeaders }, (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res);
    });
    proxyReq.on('error', (error) => {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: error.message || '代理请求失败' }));
    });
    req.pipe(proxyReq);
  });
  proxyServer.listen(PORT, '127.0.0.1', () => {
    console.log(`GangWa proxy listening on http://localhost:${PORT} -> ${PROXY_TARGET}`);
  });
  return;
}

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error('SESSION_SECRET 未配置或长度不足');
}

const allowGuestLogin = process.env.ALLOW_GUEST_LOGIN === 'true';
const adminOpenids = new Set((process.env.ADMIN_OPENIDS || '').split(',').map((item) => item.trim()).filter(Boolean));
const sessionKeyCache = new Map();

const initialData = {
  users: [],
  memberMonthlyStats: {},
  squadHistory: {},
  memberStatsConfig: {
    substituteStartedAt: Date.now()
  },
  departedSquadSnapshots: {},
  groupVerificationAudits: [],
  squads: [
    {
      id: 1,
      title: '排位复健车',
      code: '排位集结',
      creatorOpenid: 'mock_user_002',
      creatorName: '老张',
      departTime: '21:30:00',
      capacity: 5,
      note: '缺辅助，语音开黑，别鸽。',
      tags: ['接受分差', '排位车'],
      status: 'recruiting',
      passengers: [
        { id: 1, openid: 'mock_user_002', nickname: '老张', role: '队长', isLeader: true },
        { id: 2, openid: 'mock_user_003', nickname: '阿强', role: '', note: '21:40 到' }
      ]
    },
    {
      id: 2,
      title: '夜猫娱乐车',
      code: '夜猫行动',
      creatorOpenid: 'mock_user_004',
      creatorName: '阿坤',
      departTime: '22:40:00',
      capacity: 5,
      note: '快乐局，输赢随缘，主打一个不红温。',
      tags: ['不接受分差', '匹配车'],
      status: 'recruiting',
      passengers: [
        { id: 4, openid: 'mock_user_004', nickname: '阿坤', role: '队长', isLeader: true }
      ]
    }
  ],
  settings: {}
};

const rateLimitBuckets = new Map();

const squadDepartAt = (squad) => {
  const date = String(squad?.departDate || '');
  const time = String(squad?.departTime || '').slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return Number.POSITIVE_INFINITY;
  return new Date(`${date}T${time}:00+08:00`).getTime();
};

const isSquadDeparted = (squad, now = Date.now()) => squadDepartAt(squad) <= now;

const isTrustedProxy = (remoteAddress) => (
  remoteAddress === '127.0.0.1' || remoteAddress === '::1' || remoteAddress === '::ffff:127.0.0.1'
);

const getClientIp = (req) => {
  const remoteAddress = req.socket.remoteAddress || 'unknown';
  const forwarded = req.headers['x-forwarded-for'];
  if (isTrustedProxy(remoteAddress) && typeof forwarded === 'string' && forwarded) {
    const forwardedIps = forwarded.split(',').map((item) => item.trim()).filter((item) => net.isIP(item));
    if (forwardedIps.length > 0) return forwardedIps[forwardedIps.length - 1];
  }
  return remoteAddress;
};

const checkRateLimit = (req, bucketName, limit, windowMs) => {
  const key = `${bucketName}:${getClientIp(req)}`;
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key) || { count: 0, resetAt: now + windowMs };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + windowMs;
  }
  bucket.count += 1;
  rateLimitBuckets.set(key, bucket);
  if (bucket.count > limit) throw Object.assign(new Error('操作过于频繁，请稍后再试'), { status: 429 });
};

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateLimitBuckets.entries()) {
    if (now > bucket.resetAt) rateLimitBuckets.delete(key);
  }
}, 10 * 60 * 1000).unref();

const ensureData = () => {
  if (!fs.existsSync(DATA_FILE)) {
    writeFileAtomic(DATA_FILE, JSON.stringify(initialData, null, 2));
  }
};

const readData = () => {
  ensureData();
  const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  data.users = Array.isArray(data.users) ? data.users : [];
  let changed = false;
  if (!data.memberMonthlyStats || typeof data.memberMonthlyStats !== 'object' || Array.isArray(data.memberMonthlyStats)) {
    data.memberMonthlyStats = {};
    changed = true;
  }
  if (normalizeSquadHistoryData(data)) changed = true;
  if (normalizeMemberStatsData(data)) changed = true;
  if (normalizeGroupVerificationAudits(data)) changed = true;
  data.users.forEach((user) => {
    delete user.sessionKey;
    if (user.subscribedTemplateIds) {
      delete user.subscribedTemplateIds;
      changed = true;
    }
    if (!Array.isArray(user.subscriptionGrants)) {
      user.subscriptionGrants = [];
      changed = true;
    }
    if (typeof user.gameId !== 'string') {
      user.gameId = '';
      changed = true;
    }
  });
  data.squads = Array.isArray(data.squads) ? data.squads : [];
  data.squads.forEach((squad) => {
    if (!squad.createdAt) {
      squad.createdAt = Number(squad.id) || Date.now();
      changed = true;
    }
    if (typeof squad.creatorGameId !== 'string') {
      const creator = data.users.find((user) => user.openid === squad.creatorOpenid);
      squad.creatorGameId = creator?.gameId || '';
      changed = true;
    }
    squad.passengers = Array.isArray(squad.passengers) ? squad.passengers : [];
    if (!Array.isArray(squad.substitutes)) {
      squad.substitutes = [];
      changed = true;
    }
    [...squad.passengers, ...squad.substitutes].forEach((passenger) => {
      if (typeof passenger.gameId !== 'string') {
        const user = data.users.find((item) => item.openid === passenger.openid);
        passenger.gameId = user?.gameId || '';
        changed = true;
      }
    });
  });
  if (captureDepartedSquadSnapshots(data)) changed = true;
  const activeSquads = data.squads.filter((squad) => squadDepartAt(squad) + SQUAD_RETENTION_MS > Date.now());
  if (activeSquads.length !== data.squads.length) {
    const activeIds = new Set(activeSquads.map((squad) => squad.id));
    data.users.forEach((user) => {
      user.joinedSquadIds = (user.joinedSquadIds || []).filter((id) => activeIds.has(id));
      user.createdSquadIds = (user.createdSquadIds || []).filter((id) => activeIds.has(id));
      user.subscriptionGrants = (user.subscriptionGrants || []).filter((grant) => activeIds.has(grant.squadId));
    });
    data.squads = activeSquads;
    changed = true;
  }
  data.settings = data.settings || {};
  if (changed) writeData(data);
  return data;
};

const writeData = (data) => {
  if (Array.isArray(data.users)) data.users.forEach((user) => { delete user.sessionKey; });
  writeFileAtomic(DATA_FILE, JSON.stringify(data, null, 2));
};

let writeQueue = Promise.resolve();

const withWriteLock = async (handler, { shouldWrite = () => true } = {}) => {
  const task = writeQueue.then(async () => {
    const data = readData();
    const result = await handler(data);
    if (shouldWrite(result)) writeData(data);
    return result;
  });
  writeQueue = task.catch(() => undefined);
  return task;
};

const base64url = (value) => Buffer.from(value).toString('base64url');
const hmac = (value) => crypto.createHmac('sha256', process.env.SESSION_SECRET).update(value).digest('base64url');

const createToken = (userOpenid) => {
  const payload = base64url(JSON.stringify({ openid: userOpenid, exp: Date.now() + TOKEN_TTL }));
  return `${payload}.${hmac(payload)}`;
};

const verifyToken = (token) => {
  if (!token || typeof token !== 'string') throw Object.assign(new Error('请先登录'), { status: 401 });
  const [payload, signature] = token.split('.');
  if (!payload || !signature || hmac(payload) !== signature) throw Object.assign(new Error('登录已失效'), { status: 401 });
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (!data.openid || Date.now() > data.exp) throw Object.assign(new Error('登录已过期'), { status: 401 });
  return data.openid;
};

const getAuthOpenid = (req) => {
  const authorization = req.headers.authorization || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return verifyToken(match?.[1]);
};

const wxRequest = (url, payload) => new Promise((resolve, reject) => {
  const target = new URL(url);
  const body = payload ? JSON.stringify(payload) : undefined;
  const request = https.request(target, {
    method: body ? 'POST' : 'GET',
    headers: body ? {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(body)
    } : undefined
  }, (response) => {
    let responseBody = '';
    response.on('data', (chunk) => { responseBody += chunk; });
    response.on('end', () => {
      try {
        resolve(JSON.parse(responseBody));
      } catch (error) {
        reject(new Error('微信接口响应格式错误'));
      }
    });
  });
  request.on('error', reject);
  request.setTimeout(WECHAT_REQUEST_TIMEOUT_MS, () => {
    request.destroy(new Error('微信接口请求超时'));
  });
  if (body) request.write(body);
  request.end();
});

let accessTokenCache = { token: '', expiresAt: 0 };
let accessTokenRequest = null;

const getWechatAccessToken = async () => {
  if (!process.env.WECHAT_APP_ID || !process.env.WECHAT_APP_SECRET) throw new Error('微信接口配置缺失');
  if (accessTokenCache.token && Date.now() < accessTokenCache.expiresAt) return accessTokenCache.token;
  if (accessTokenRequest) return accessTokenRequest;

  accessTokenRequest = (async () => {
    const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
    url.searchParams.set('grant_type', 'client_credential');
    url.searchParams.set('appid', process.env.WECHAT_APP_ID);
    url.searchParams.set('secret', process.env.WECHAT_APP_SECRET);
    const result = await wxRequest(url);
    if (!result.access_token) throw new Error(result.errmsg || '获取微信 access_token 失败');
    accessTokenCache = {
      token: result.access_token,
      expiresAt: Date.now() + Math.max(Number(result.expires_in || 7200) - 300, 60) * 1000
    };
    return accessTokenCache.token;
  })();

  try {
    return await accessTokenRequest;
  } finally {
    accessTokenRequest = null;
  }
};

const code2Session = async (code) => {
  if (!process.env.WECHAT_APP_ID || !process.env.WECHAT_APP_SECRET) throw new Error('微信登录配置缺失');
  const url = new URL('https://api.weixin.qq.com/sns/jscode2session');
  url.searchParams.set('appid', process.env.WECHAT_APP_ID);
  url.searchParams.set('secret', process.env.WECHAT_APP_SECRET);
  url.searchParams.set('js_code', code);
  url.searchParams.set('grant_type', 'authorization_code');
  const result = await wxRequest(url);
  if (!result.openid) throw new Error(result.errmsg || '微信登录失败');
  return { openid: result.openid, sessionKey: result.session_key };
};

const decryptWechatData = (sessionKey, encryptedData, iv) => {
  const decipher = crypto.createDecipheriv('aes-128-cbc', Buffer.from(sessionKey, 'base64'), Buffer.from(iv, 'base64'));
  decipher.setAutoPadding(true);
  const decoded = Buffer.concat([decipher.update(Buffer.from(encryptedData, 'base64')), decipher.final()]);
  const result = JSON.parse(decoded.toString('utf8'));
  if (result.watermark?.appid && result.watermark.appid !== process.env.WECHAT_APP_ID) throw new Error('微信群数据来源不匹配');
  if (!result.openGId) throw new Error('未获取到微信群标识');
  return result.openGId;
};

const text = (value, field, maxLength, { required = true } = {}) => {
  if (typeof value !== 'string') {
    if (!required && value == null) return '';
    throw new Error(`${field}格式错误`);
  }
  const next = value.trim();
  if (required && !next) throw new Error(`请填写${field}`);
  if (next.length > maxLength) throw new Error(`${field}不能超过${maxLength}个字符`);
  return next;
};

const nickname = (value) => text(value || '未命名成员', '昵称', 20);
const gameId = (value, { required = true } = {}) => text(value || '', '游戏ID', 40, { required });
const squadTitle = (value) => {
  const next = text(value, '车队名称', 20);
  if (getSquadTitleLength(next) > 20) {
    throw new Error('车队名称最多10个中文或20个英文字符');
  }
  return next;
};
const getBeijingDate = () => new Date(Date.now() + BEIJING_OFFSET).toISOString().slice(0, 10);
const departDate = (value) => {
  const next = text(value || getBeijingDate(), '发车日期', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(next)) throw new Error('发车日期格式应为 YYYY-MM-DD');
  return next;
};
const departTime = (value) => {
  const next = text(value, '发车时间', 8);
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(next)) return `${next}:00`;
  if (!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(next)) throw new Error('发车时间格式应为 HH:mm:ss');
  return next;
};
const capacity = normalizeSquadCapacity;
const tags = (value) => {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.map((item) => text(String(item), '标签', 12, { required: false })).filter((item) => SQUAD_TAG_SET.has(item)))).slice(0, 6);
};

const subscriptionTemplateIds = (value, allowedTemplateIds = SUBSCRIBE_TEMPLATE_ID_SET) => {
  if (!Array.isArray(value)) return [];
  return Array.from(new Set(value.filter((templateId) => typeof templateId === 'string' && allowedTemplateIds.has(templateId)))).slice(0, 2);
};

const normalizeSquad = (squad) => {
  const passengers = Array.isArray(squad.passengers) ? squad.passengers : [];
  const substitutes = Array.isArray(squad.substitutes) ? squad.substitutes : [];
  const squadTags = Array.isArray(squad.tags) ? squad.tags : [];
  const squadCapacity = capacity(squad.capacity || 5);
  return {
    ...squad,
    passengers,
    substitutes,
    tags: squadTags,
    departDate: squad.departDate || getBeijingDate(),
    capacity: squadCapacity,
    createdAt: squad.createdAt || Number(squad.id) || Date.now(),
    status: isSquadDeparted(squad) ? 'departed' : passengers.length >= squadCapacity ? 'ready' : 'recruiting'
  };
};

const sortSquadsSmart = (items, now = Date.now()) => [...items].sort((left, right) => {
  const leftDeparted = isSquadDeparted(left, now);
  const rightDeparted = isSquadDeparted(right, now);
  if (leftDeparted !== rightDeparted) return leftDeparted ? 1 : -1;
  if (leftDeparted && rightDeparted) return squadDepartAt(left) - squadDepartAt(right);
  const leftReached = left.passengers.length >= left.capacity;
  const rightReached = right.passengers.length >= right.capacity;
  if (leftReached !== rightReached) return leftReached ? 1 : -1;
  const dateDifference = String(left.departDate).localeCompare(String(right.departDate));
  if (dateDifference !== 0) return dateDifference;
  const completionDifference = (right.passengers.length / right.capacity) - (left.passengers.length / left.capacity);
  if (completionDifference !== 0) return completionDifference;
  const timeDifference = String(left.departTime).localeCompare(String(right.departTime));
  if (timeDifference !== 0) return timeDifference;
  return Number(left.createdAt || left.id) - Number(right.createdAt || right.id);
});

const publicDepartTime = (value) => String(value || '--:--').slice(0, 5);

const publicSquad = (squad, viewerOpenid = '') => {
  const normalized = normalizeSquad(squad);
  const { creatorOpenid, reminderSentAt, reminderAttemptedAt, reminderAttemptCount, ...rest } = normalized;
  return {
    ...rest,
    departTime: publicDepartTime(rest.departTime),
    isCreator: Boolean(viewerOpenid && creatorOpenid === viewerOpenid),
    isJoined: Boolean(viewerOpenid && [...normalized.passengers, ...normalized.substitutes]
      .some((passenger) => passenger.openid === viewerOpenid)),
    passengers: normalized.passengers.map(({ openid, ...passenger }) => ({
      ...passenger,
      isSelf: Boolean(viewerOpenid && openid === viewerOpenid)
    })),
    substitutes: normalized.substitutes.map(({ openid, ...passenger }) => ({
      ...passenger,
      isSelf: Boolean(viewerOpenid && openid === viewerOpenid)
    }))
  };
};

const publicUser = (user) => {
  const { sessionKey, subscriptionGrants, subscribedTemplateIds, ...rest } = user;
  return {
    ...rest,
    role: isAdmin(user) ? 'admin' : (user.role || 'member'),
    isRootAdmin: adminOpenids.has(user.openid)
  };
};

const send = (res, status, payload) => {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization'
  });
  res.end(JSON.stringify(payload));
};

const ok = (res, data) => send(res, 200, { ok: true, data });
const fail = (res, status, message) => send(res, status, { ok: false, message });

const serveStaticAsset = (req, res, pathname) => {
  let relativePath;
  try {
    relativePath = decodeURIComponent(pathname.replace(/^\/assets\//, 'assets/'));
  } catch {
    fail(res, 400, '资源路径格式错误');
    return true;
  }
  const filePath = path.resolve(PUBLIC_DIR, relativePath);
  const relativeToPublic = path.relative(PUBLIC_DIR, filePath);
  if (relativeToPublic.startsWith('..') || path.isAbsolute(relativeToPublic) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;

  const ext = path.extname(filePath).toLowerCase();
  const contentType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.png' ? 'image/png' : 'application/octet-stream';
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': fs.statSync(filePath).size,
    'cache-control': 'public, max-age=31536000, immutable'
  });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(filePath).pipe(res);
  return true;
};

const parseBody = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > MAX_BODY_SIZE) {
      reject(new Error('请求体过大'));
      req.destroy();
    }
  });
  req.on('end', () => {
    if (!body) {
      resolve({});
      return;
    }
    try {
      resolve(JSON.parse(body));
    } catch (error) {
      reject(new Error('请求体格式错误'));
    }
  });
  req.on('error', reject);
});

const getOrCreateUser = (data, userOpenid, userNickname = '未命名成员') => {
  let user = data.users.find((item) => item.openid === userOpenid);
  if (!user) {
    user = { openid: userOpenid, nickname: userNickname, gameId: '', joinedSquadIds: [], createdSquadIds: [], subscriptionGrants: [], disabled: false };
    data.users.push(user);
  }
  if (user.disabled == null) user.disabled = false;
  if (typeof user.gameId !== 'string') user.gameId = '';
  if (!Array.isArray(user.subscriptionGrants)) user.subscriptionGrants = [];
  return user;
};

const findSquad = (data, squadId) => data.squads.find((item) => item.id === squadId);
const getAllowedGroupOpenGid = (data) => process.env.ALLOWED_GROUP_OPEN_GID || data.settings?.allowedGroupOpenGid || '';
const publicUserWithAccess = (data, user) => ({
  ...publicUser(user),
  isGroupBound: Boolean(getAllowedGroupOpenGid(data)),
  groupBoundAt: Number(data.settings?.allowedGroupBoundAt || 0)
});
const getGroupBindingState = (data) => {
  const allowedGroupOpenGid = getAllowedGroupOpenGid(data);
  return {
    isBound: Boolean(allowedGroupOpenGid),
    allowedGroupOpenGid,
    boundAt: data.settings?.allowedGroupBoundAt || 0,
    boundBy: data.settings?.allowedGroupBoundBy || ''
  };
};
const isAdmin = (userOrOpenid) => {
  if (typeof userOrOpenid === 'string') return adminOpenids.has(userOrOpenid);
  return adminOpenids.has(userOrOpenid.openid) || userOrOpenid.role === 'admin';
};

const isGroupVerified = (data, user) => {
  const allowedGroupOpenGid = getAllowedGroupOpenGid(data);
  return isValidGroupVerification({
    isRootAdmin: adminOpenids.has(user.openid),
    allowedGroupOpenGid,
    allowedGroupBoundAt: data.settings?.allowedGroupBoundAt,
    groupOpenGid: user.groupOpenGid,
    groupVerified: user.groupVerified,
    groupVerifiedAt: user.groupVerifiedAt,
    now: Date.now(),
    ttl: GROUP_VERIFY_TTL
  });
};

const requireActiveUser = (req, data, { requireGroup = true } = {}) => {
  const user = getOrCreateUser(data, getAuthOpenid(req));
  if (user.disabled) throw Object.assign(new Error(user.disabledReason || '账号已被管理员禁用'), { status: 403 });
  if (requireGroup && !getAllowedGroupOpenGid(data) && !adminOpenids.has(user.openid)) throw Object.assign(new Error('请等待管理页绑定微信群'), { status: 403 });
  if (requireGroup && !isGroupVerified(data, user)) throw Object.assign(new Error('请从指定微信群进入完成准入验证'), { status: 403 });
  return user;
};

const requireAdmin = (req, data) => {
  const user = requireActiveUser(req, data, { requireGroup: false });
  if (!isAdmin(user)) throw Object.assign(new Error('需要管理员权限'), { status: 403 });
  if (!getAllowedGroupOpenGid(data) && !adminOpenids.has(user.openid)) throw Object.assign(new Error('请等待管理页绑定微信群'), { status: 403 });
  if (!adminOpenids.has(user.openid) && !isGroupVerified(data, user)) throw Object.assign(new Error('请从指定微信群进入完成准入验证'), { status: 403 });
  return user;
};

const requireRootAdmin = (req, data) => {
  const user = requireAdmin(req, data);
  if (!adminOpenids.has(user.openid)) throw Object.assign(new Error('需要根管理员权限'), { status: 403 });
  return user;
};

const syncUserProfileInSquads = (data, userOpenid, nextNickname, nextGameId) => {
  data.squads.forEach((squad) => {
    let changed = false;
    if (squad.creatorOpenid === userOpenid) {
      squad.creatorName = nextNickname;
      squad.creatorGameId = nextGameId;
      changed = true;
    }
    squad.passengers = squad.passengers.map((passenger) => {
      if (passenger.openid !== userOpenid) return passenger;
      changed = true;
      return { ...passenger, nickname: nextNickname, gameId: nextGameId };
    });
    squad.substitutes = (squad.substitutes || []).map((passenger) => {
      if (passenger.openid !== userOpenid) return passenger;
      changed = true;
      return { ...passenger, nickname: nextNickname, gameId: nextGameId };
    });
    if (changed) syncSquadHistoryRecord(data, squad);
  });
};

const syncUserNicknameInSquads = (data, userOpenid, nextNickname) => {
  const user = data.users.find((item) => item.openid === userOpenid);
  syncUserProfileInSquads(data, userOpenid, nextNickname, user?.gameId || '');
};

const getNicknameFromSquads = (data, userOpenid) => {
  for (const squad of data.squads) {
    const passenger = squad.passengers.find((item) => item.openid === userOpenid && item.nickname && item.nickname !== '未命名成员');
    if (passenger) return passenger.nickname;
    const substitute = (squad.substitutes || []).find((item) => item.openid === userOpenid && item.nickname && item.nickname !== '未命名成员');
    if (substitute) return substitute.nickname;
    if (squad.creatorOpenid === userOpenid && squad.creatorName && squad.creatorName !== '未命名成员') return squad.creatorName;
  }
  return '';
};

const hasSubscription = (data, userOpenid, templateId, squadId) => {
  const user = data.users.find((item) => item.openid === userOpenid);
  return hasSubscriptionGrant(user, templateId, squadId);
};

const removeSubscription = async (userOpenid, templateId, squadId) => withWriteLock((data) => {
  const user = data.users.find((item) => item.openid === userOpenid);
  consumeSubscriptionGrant(user, templateId, squadId);
});

const sendSubscribeMessage = async ({ dataSnapshot, touser, templateId, squadId, page, data }) => {
  if (!touser || !templateId) return 'skipped';
  if (!hasSubscription(dataSnapshot, touser, templateId, squadId)) return 'skipped';
  if (String(touser).startsWith('guest_') || String(touser).startsWith('mock_')) return 'skipped';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const accessToken = await getWechatAccessToken();
      const url = new URL('https://api.weixin.qq.com/cgi-bin/message/subscribe/send');
      url.searchParams.set('access_token', accessToken);
      const result = await wxRequest(url, { touser, template_id: templateId, page, data });
      if (!result.errcode) {
        await removeSubscription(touser, templateId, squadId);
        console.info('[Subscribe] sent', { templateId, squadId });
        return 'sent';
      }

      console.warn('[Subscribe] send failed', {
        errcode: result.errcode,
        errmsg: result.errmsg,
        templateId,
        squadId,
        attempt
      });
      if (result.errcode === 43101) {
        await removeSubscription(touser, templateId, squadId);
        return 'skipped';
      }
      if (result.errcode === 47003) return 'invalid';
      if ([40001, 40014, 42001].includes(result.errcode) && attempt === 1) {
        accessTokenCache = { token: '', expiresAt: 0 };
        continue;
      }
      return 'retry';
    } catch (error) {
      console.warn('[Subscribe] send skipped', {
        message: error.message || error,
        templateId,
        squadId,
        attempt
      });
      if (attempt === 2) return 'retry';
    }
  }

  return 'retry';
};

const notifySquadFull = (dataSnapshot, userOpenid, squad) => {
  const message = buildSquadFullMessage(squad);
  return sendSubscribeMessage({
    dataSnapshot,
    touser: userOpenid,
    templateId: SUBSCRIBE_TEMPLATE_IDS.squadMemberChanged,
    squadId: squad.id,
    page: `/pages/detail/index?id=${squad.id}`,
    data: {
      thing78: { value: message.participantCount },
      thing63: { value: message.passengerNames }
    }
  });
};

const notifyStatusChanged = (dataSnapshot, userOpenid, squad, thing) => sendSubscribeMessage({
  dataSnapshot,
  touser: userOpenid,
  templateId: SUBSCRIBE_TEMPLATE_IDS.squadStatusChanged,
  squadId: squad.id,
  page: `/pages/detail/index?id=${squad.id}`,
  data: {
    phrase21: { value: thing },
    thing1: { value: String(squad.creatorName || '未命名成员').slice(0, 20) }
  }
});

const notifyDepartReminder = (dataSnapshot, userOpenid, squad) => sendSubscribeMessage({
  dataSnapshot,
  touser: userOpenid,
  templateId: SUBSCRIBE_TEMPLATE_IDS.squadStatusChanged,
  squadId: squad.id,
  page: `/pages/detail/index?id=${squad.id}`,
  data: {
    phrase21: { value: SUBSCRIBE_STATUS_PHRASES.departingSoon },
    thing1: { value: `${publicDepartTime(squad.departTime)} ${squad.title}`.slice(0, 20) }
  }
});

const runScheduledMaintenance = async () => {
  const jobs = await withWriteLock((data) => {
    const now = Date.now();
    const reminders = [];
    data.squads.forEach((squad) => {
      const untilDepart = squadDepartAt(squad) - now;
      const lastAttemptAt = Number(squad.reminderAttemptedAt || 0);
      if (
        untilDepart <= 0
        || untilDepart > DEPART_REMINDER_BEFORE_MS
        || squad.reminderSentAt
        || now - lastAttemptAt < DEPART_REMINDER_RETRY_INTERVAL_MS
      ) return;
      squad.reminderAttemptedAt = now;
      squad.reminderAttemptCount = Number(squad.reminderAttemptCount || 0) + 1;
      reminders.push({
        squad: normalizeSquad(squad),
        recipients: Array.from(new Set(
          [...squad.passengers, ...(squad.substitutes || [])]
            .map((passenger) => passenger.openid)
            .filter(Boolean)
        ))
      });
    });
    return { reminders, dataSnapshot: JSON.parse(JSON.stringify(data)) };
  }, { shouldWrite: ({ reminders }) => reminders.length > 0 });

  await Promise.all(jobs.reminders.map(async ({ squad, recipients }) => {
    const results = await Promise.all(recipients.map((userOpenid) => notifyDepartReminder(jobs.dataSnapshot, userOpenid, squad)));
    const shouldRetry = results.includes('retry') && Number(squad.reminderAttemptCount || 0) < DEPART_REMINDER_MAX_ATTEMPTS;
    await withWriteLock((data) => {
      const liveSquad = findSquad(data, squad.id);
      if (!liveSquad) return;
      if (!shouldRetry || isSquadDeparted(liveSquad)) liveSquad.reminderSentAt = Date.now();
    });
  }));
};

const loginResponse = async (userOpenid, userNickname, sessionKey, userGameId = '') => withWriteLock((data) => {
  const user = getOrCreateUser(data, userOpenid, userNickname);
  if (userNickname && userNickname !== '未命名成员') {
    user.nickname = userNickname;
    if (userGameId) user.gameId = userGameId;
    syncUserProfileInSquads(data, user.openid, userNickname, user.gameId || '');
  } else if (!user.nickname || user.nickname === '未命名成员') {
    const recoveredNickname = getNicknameFromSquads(data, user.openid);
    if (recoveredNickname) user.nickname = recoveredNickname;
  }
  delete user.sessionKey;
  if (sessionKey) sessionKeyCache.set(user.openid, { sessionKey, expiresAt: Date.now() + TOKEN_TTL });
  return { token: createToken(user.openid), user: publicUserWithAccess(data, user) };
});

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    send(res, 200, { ok: true });
    return;
  }

  try {
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
      throw Object.assign(new Error('请求地址格式错误'), { status: 400 });
    }
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if ((req.method === 'GET' || req.method === 'HEAD') && pathname.startsWith('/assets/') && serveStaticAsset(req, res, pathname)) return;

    if (req.method === 'GET' && pathname === '/api/health') {
      ok(res, { status: 'ok' });
      return;
    }

    if (pathname === '/api/home' && req.method === 'GET') {
      const data = readData();
      const user = requireActiveUser(req, data);
      ok(res, {
        user: publicUserWithAccess(data, user),
        todayRiderCount: getTodayRiderCount(data.squads, getBeijingDate()),
        squads: sortSquadsSmart(data.squads).map((squad) => publicSquad(squad, user.openid))
      });
      return;
    }

    if (pathname === '/api/auth/guest-login' && req.method === 'POST') {
      checkRateLimit(req, 'guest-login', 10, 60 * 1000);
      if (!allowGuestLogin) throw Object.assign(new Error('访客登录未开放'), { status: 403 });
      const body = await parseBody(req);
      ok(res, await loginResponse(`guest_${crypto.randomUUID()}`, nickname(body.nickname), undefined, gameId(body.gameId, { required: false })));
      return;
    }

    if (pathname === '/api/auth/wechat-login' && req.method === 'POST') {
      checkRateLimit(req, 'wechat-login', 20, 60 * 1000);
      const body = await parseBody(req);
      const session = await code2Session(text(body.code, '微信登录 code', 256));
      ok(res, await loginResponse(session.openid, nickname(body.nickname), session.sessionKey, gameId(body.gameId, { required: false })));
      return;
    }

    if (pathname === '/api/users/me' && req.method === 'GET') {
      const data = readData();
      ok(res, publicUserWithAccess(data, requireActiveUser(req, data, { requireGroup: false })));
      return;
    }

    if (pathname === '/api/users/me' && req.method === 'PUT') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const body = await parseBody(req);
      const user = await withWriteLock((data) => {
        const current = requireActiveUser(req, data, { requireGroup: false });
        const nextNickname = nickname(body.nickname);
        const nextGameId = body.gameId == null ? current.gameId || '' : gameId(body.gameId);
        current.nickname = nextNickname;
        current.gameId = nextGameId;
        syncUserProfileInSquads(data, current.openid, nextNickname, nextGameId);
        return publicUserWithAccess(data, current);
      });
      ok(res, user);
      return;
    }

    if (pathname === '/api/users/me/group-verify' && req.method === 'POST') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const body = await parseBody(req);
      const verification = await withWriteLock((data) => {
        const user = requireActiveUser(req, data, { requireGroup: false });
        const attemptedAt = Date.now();
        const failVerification = (message, status, reason, result = 'blocked') => {
          appendGroupVerificationAudit(data, user, { result, reason }, attemptedAt);
          return { error: Object.assign(new Error(message), { status }) };
        };
        const session = sessionKeyCache.get(user.openid);
        if (!session || attemptedAt > session.expiresAt) {
          return failVerification('请重新登录后验证微信群', 400, 'session_expired', 'failed');
        }
        let groupOpenGid;
        try {
          groupOpenGid = decryptWechatData(
            session.sessionKey,
            text(body.encryptedData, '群加密数据', 4096),
            text(body.iv, '群加密向量', 256)
          );
        } catch (error) {
          return failVerification(error.message || '微信群信息解析失败', 400, 'decrypt_failed', 'failed');
        }
        const allowedGroupOpenGid = getAllowedGroupOpenGid(data);
        if (!allowedGroupOpenGid) {
          return failVerification('请等待管理页绑定微信群', 403, 'group_not_bound');
        }
        if (groupOpenGid !== allowedGroupOpenGid) {
          return failVerification('不在允许的微信群内', 403, 'group_mismatch');
        }
        user.groupOpenGid = groupOpenGid;
        user.groupVerified = true;
        user.groupVerifiedAt = attemptedAt;
        appendGroupVerificationAudit(data, user, { result: 'success', reason: 'verified' }, attemptedAt);
        return { data: { user: publicUserWithAccess(data, user), groupOpenGid } };
      });
      if (verification.error) throw verification.error;
      ok(res, verification.data);
      return;
    }

    if (pathname === '/api/admin/users' && req.method === 'GET') {
      const data = readData();
      const admin = requireAdmin(req, data);
      ok(res, data.users.filter((user) => user.openid !== admin.openid && !adminOpenids.has(user.openid) && user.nickname !== '未命名成员').map(publicUser));
      return;
    }

    if (pathname === '/api/admin/stats/members' && req.method === 'GET') {
      const data = readData();
      requireAdmin(req, data);
      const legacyMonth = url.searchParams.get('month');
      const startMonth = url.searchParams.get('startMonth') || legacyMonth || getBeijingMonth();
      const endMonth = url.searchParams.get('endMonth') || legacyMonth || startMonth;
      const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
      if (!monthPattern.test(startMonth) || !monthPattern.test(endMonth)) {
        throw Object.assign(new Error('统计月份格式错误'), { status: 400 });
      }
      if (startMonth > endMonth) {
        throw Object.assign(new Error('开始月份不能晚于结束月份'), { status: 400 });
      }
      ok(res, {
        startMonth,
        endMonth,
        members: getMemberMonthlyStats(data, startMonth, endMonth)
      });
      return;
    }

    const adminUserMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)\/(disable|enable|promote|demote)$/);
    if (adminUserMatch && req.method === 'POST') {
      checkRateLimit(req, 'admin-write', 60, 60 * 1000);
      const body = await parseBody(req);
      const targetOpenid = decodeURIComponent(adminUserMatch[1]);
      const action = adminUserMatch[2];
      const user = await withWriteLock((data) => {
        const admin = action === 'promote' || action === 'demote' ? requireRootAdmin(req, data) : requireAdmin(req, data);
        const target = getOrCreateUser(data, targetOpenid);
        if (target.openid === admin.openid) throw Object.assign(new Error('不能操作当前管理员自己'), { status: 400 });
        if (action === 'demote' && adminOpenids.has(target.openid)) throw Object.assign(new Error('不能取消根管理员权限'), { status: 400 });
        if (action === 'disable') {
          target.disabled = true;
          target.disabledAt = Date.now();
          target.disabledBy = admin.openid;
          target.disabledReason = text(body.reason || '管理员禁用', '禁用原因', 80, { required: false }) || '管理员禁用';
        } else if (action === 'enable') {
          target.disabled = false;
          target.enabledAt = Date.now();
          target.enabledBy = admin.openid;
          target.disabledReason = '';
        } else if (action === 'promote') {
          target.role = 'admin';
          target.promotedAt = Date.now();
          target.promotedBy = admin.openid;
          target.disabled = false;
          target.disabledReason = '';
        } else {
          target.role = 'member';
          target.demotedAt = Date.now();
          target.demotedBy = admin.openid;
        }
        return publicUser(target);
      });
      ok(res, user);
      return;
    }

    if (pathname === '/api/admin/group/binding' && req.method === 'GET') {
      const data = readData();
      requireAdmin(req, data);
      ok(res, getGroupBindingState(data));
      return;
    }

    if (pathname === '/api/admin/group/bind' && req.method === 'POST') {
      checkRateLimit(req, 'admin-write', 60, 60 * 1000);
      const body = await parseBody(req);
      const result = await withWriteLock((data) => {
        const admin = requireRootAdmin(req, data);
        if (getAllowedGroupOpenGid(data)) throw Object.assign(new Error('已绑定准入微信群，请先解绑后再绑定'), { status: 400 });
        const session = sessionKeyCache.get(admin.openid);
        if (!session || Date.now() > session.expiresAt) throw Object.assign(new Error('请重新登录后绑定微信群'), { status: 400 });
        const groupOpenGid = decryptWechatData(session.sessionKey, text(body.encryptedData, '群加密数据', 4096), text(body.iv, '群加密向量', 256));
        data.settings.allowedGroupOpenGid = groupOpenGid;
        data.settings.allowedGroupBoundAt = Date.now();
        data.settings.allowedGroupBoundBy = admin.openid;
        admin.groupOpenGid = groupOpenGid;
        admin.groupVerified = true;
        admin.groupVerifiedAt = Date.now();
        return getGroupBindingState(data);
      });
      ok(res, result);
      return;
    }

    if (pathname === '/api/admin/group/unbind' && req.method === 'POST') {
      checkRateLimit(req, 'admin-write', 60, 60 * 1000);
      const result = await withWriteLock((data) => {
        requireRootAdmin(req, data);
        clearGroupScopedData(data, isAdmin);
        return getGroupBindingState(data);
      });
      sessionKeyCache.clear();
      ok(res, result);
      return;
    }

    if (pathname === '/api/squads' && req.method === 'GET') {
      const data = readData();
      const user = requireActiveUser(req, data);
      ok(res, sortSquadsSmart(data.squads).map((squad) => publicSquad(squad, user.openid)));
      return;
    }

    if (pathname === '/api/squads/nearby' && req.method === 'GET') {
      const data = readData();
      const user = requireActiveUser(req, data);
      const queryDate = departDate(url.searchParams.get('departDate'));
      const queryTime = departTime(url.searchParams.get('departTime'));
      const excludeId = Number(url.searchParams.get('excludeId') || 0);
      const targetAt = squadDepartAt({ departDate: queryDate, departTime: queryTime });
      const now = Date.now();
      const nearby = data.squads.filter((squad) => isNearbyRecruitingSquad({
        squad,
        excludeId,
        queryDate,
        targetAt,
        now,
        departAt: squadDepartAt(squad),
        windowMs: 30 * 60 * 1000
      }));
      ok(res, nearby.map((squad) => publicSquad(squad, user.openid)));
      return;
    }

    if (pathname === '/api/squads' && req.method === 'POST') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const body = await parseBody(req);
      const nextSquadTitle = squadTitle(body.title);
      const squadDepartDate = departDate(body.departDate);
      const squadDepartTime = departTime(body.departTime);
      const squadCapacity = capacity(body.capacity || 5);
      const squadNote = text(body.note || '无备注', '备注', 120, { required: false }) || '无备注';
      const squadTags = tags(body.tags);
      const requestedSubscriptionTemplateIds = subscriptionTemplateIds(body.subscriptionTemplateIds);
      if (squadDepartAt({ departDate: squadDepartDate, departTime: squadDepartTime }) <= Date.now()) {
        throw Object.assign(new Error('发车时间必须晚于当前时间'), { status: 400 });
      }
      const { squad, viewerOpenid } = await withWriteLock((data) => {
        const user = requireActiveUser(req, data);
        if (!user.nickname || user.nickname === '未命名成员' || !user.gameId) {
          throw Object.assign(new Error('请先到我的页面完善昵称和游戏ID'), { status: 400 });
        }
        const id = Math.max(0, ...data.squads.map((item) => item.id)) + 1;
        const createdAt = Date.now();
        const nextSquad = normalizeSquad({
          id,
          title: nextSquadTitle,
          code: '自定义车队',
          creatorOpenid: user.openid,
          creatorName: user.nickname,
          creatorGameId: user.gameId,
          departDate: squadDepartDate,
          departTime: squadDepartTime,
          capacity: squadCapacity,
          note: squadNote,
          tags: squadTags,
          status: 'recruiting',
          createdAt,
          passengers: [{ id: createdAt, openid: user.openid, nickname: user.nickname, gameId: user.gameId, role: '队长', isLeader: true }]
        });
        data.squads.unshift(nextSquad);
        syncSquadHistoryRecord(data, nextSquad, createdAt);
        user.createdSquadIds = Array.from(new Set([...(user.createdSquadIds || []), id]));
        user.joinedSquadIds = Array.from(new Set([...(user.joinedSquadIds || []), id]));
        addSubscriptionGrants(user, requestedSubscriptionTemplateIds, id, SUBSCRIBE_TEMPLATE_ID_SET);
        return { squad: nextSquad, viewerOpenid: user.openid };
      });
      ok(res, publicSquad(squad, viewerOpenid));
      return;
    }

    const squadMatch = pathname.match(/^\/api\/squads\/(\d+)$/);
    if (squadMatch && req.method === 'GET') {
      const data = readData();
      const user = requireActiveUser(req, data);
      const squad = findSquad(data, Number(squadMatch[1]));
      if (!squad) return fail(res, 404, '车队不存在');
      ok(res, publicSquad(squad, user.openid));
      return;
    }

    if (squadMatch && req.method === 'PUT') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const body = await parseBody(req);
      const nextSquadTitle = squadTitle(body.title);
      const squadDepartDate = departDate(body.departDate);
      const squadDepartTime = departTime(body.departTime);
      const squadCapacity = capacity(body.capacity || 5);
      const squadNote = text(body.note || '无备注', '备注', 120, { required: false }) || '无备注';
      const squadTags = tags(body.tags);
      if (squadDepartAt({ departDate: squadDepartDate, departTime: squadDepartTime }) <= Date.now()) {
        throw Object.assign(new Error('发车时间必须晚于当前时间'), { status: 400 });
      }
      const { squad, viewerOpenid } = await withWriteLock((data) => {
        const user = requireActiveUser(req, data);
        const nextSquad = findSquad(data, Number(squadMatch[1]));
        if (!nextSquad) throw Object.assign(new Error('车队不存在'), { status: 404 });
        if (nextSquad.creatorOpenid !== user.openid) throw Object.assign(new Error('只有队长可以修改车队信息'), { status: 403 });
        if (isSquadDeparted(nextSquad)) throw Object.assign(new Error('已发车车队不支持修改'), { status: 400 });
        if (
          nextSquad.passengers.some((passenger) => passenger.openid !== user.openid)
          || (nextSquad.substitutes || []).length > 0
        ) {
          throw Object.assign(new Error('车队已有成员，不支持修改信息'), { status: 400 });
        }
        Object.assign(nextSquad, {
          title: nextSquadTitle,
          departDate: squadDepartDate,
          departTime: squadDepartTime,
          capacity: squadCapacity,
          note: squadNote,
          tags: squadTags
        });
        syncSquadHistoryRecord(data, nextSquad);
        return { squad: normalizeSquad(nextSquad), viewerOpenid: user.openid };
      });
      ok(res, publicSquad(squad, viewerOpenid));
      return;
    }

    if (squadMatch && req.method === 'DELETE') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const { dismissedSquad, dataSnapshot, userOpenid } = await withWriteLock((data) => {
        const user = requireActiveUser(req, data);
        const squadId = Number(squadMatch[1]);
        const squad = findSquad(data, squadId);
        if (!squad) throw Object.assign(new Error('车队不存在'), { status: 404 });
        if (squad.creatorOpenid !== user.openid && !isAdmin(user)) {
          throw Object.assign(new Error('只有发起人或管理员可以解散车队'), { status: 403 });
        }
        if (isSquadDeparted(squad)) throw Object.assign(new Error('已发车车队不支持解散'), { status: 400 });
        const snapshot = normalizeSquad({
          ...squad,
          passengers: [...squad.passengers],
          substitutes: [...(squad.substitutes || [])]
        });
        const dataSnapshot = JSON.parse(JSON.stringify(data));
        incrementMemberMonthlyStat(data, user, 'dismissed');
        finalizeSquadHistoryRecord(data, snapshot, 'dismissed', Date.now(), {
          reason: 'manual_dismissal',
          finalizedByOpenid: user.openid
        });
        data.squads = data.squads.filter((item) => item.id !== squadId);
        data.users.forEach((item) => {
          item.joinedSquadIds = (item.joinedSquadIds || []).filter((id) => id !== squadId);
          item.createdSquadIds = (item.createdSquadIds || []).filter((id) => id !== squadId);
          item.subscriptionGrants = (item.subscriptionGrants || []).filter((grant) => grant.squadId !== squadId);
        });
        return { dismissedSquad: snapshot, dataSnapshot, userOpenid: user.openid };
      });
      [...dismissedSquad.passengers, ...dismissedSquad.substitutes]
        .filter((item) => item.openid !== userOpenid)
        .forEach((item) => {
        notifyStatusChanged(dataSnapshot, item.openid, dismissedSquad, SUBSCRIBE_STATUS_PHRASES.dismissed);
      });
      ok(res, null);
      return;
    }

    const joinMatch = pathname.match(/^\/api\/squads\/(\d+)\/join$/);
    if (joinMatch && req.method === 'POST') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const body = await parseBody(req);
      const nextNickname = nickname(body.nickname);
      const nextGameId = gameId(body.gameId);
      const userRole = text(body.role || '', '角色', 16, { required: false });
      const userNote = text(body.note || '', '备注', 80, { required: false });
      const joinAs = body.joinAs === 'substitute' ? 'substitute' : 'passenger';
      const requestedSubscriptionTemplateIds = subscriptionTemplateIds(
        body.subscriptionTemplateIds,
        SUBSCRIBE_TEMPLATE_ID_SET
      );
      const { squad, becameFull, dataSnapshot, viewerOpenid } = await withWriteLock((data) => {
        const user = requireActiveUser(req, data);
        const nextSquad = findSquad(data, Number(joinMatch[1]));
        if (!nextSquad) throw Object.assign(new Error('车队不存在'), { status: 404 });
        if (isRankedSquad(nextSquad) && !userRole) {
          throw Object.assign(new Error('排位车请填写段位/位置'), { status: 400 });
        }
        const substitutes = Array.isArray(nextSquad.substitutes) ? nextSquad.substitutes : [];
        const joinSeatError = getSquadJoinSeatError(nextSquad, user.openid, joinAs);
        if (joinSeatError) throw Object.assign(new Error(joinSeatError), { status: 400 });
        if (isSquadDeparted(nextSquad)) throw Object.assign(new Error('车队已发车，不支持加入'), { status: 400 });
        const previousPassengerCount = nextSquad.passengers.length;
        user.nickname = nextNickname;
        user.gameId = nextGameId;
        syncUserProfileInSquads(data, user.openid, nextNickname, nextGameId);
        const nextMember = {
          id: Date.now(),
          openid: user.openid,
          nickname: nextNickname,
          gameId: nextGameId,
          role: userRole,
          note: userNote || undefined
        };
        if (joinAs === 'substitute') substitutes.push(nextMember);
        else nextSquad.passengers.push(nextMember);
        nextSquad.substitutes = substitutes;
        syncSquadHistoryRecord(data, nextSquad);
        user.joinedSquadIds = Array.from(new Set([...(user.joinedSquadIds || []), nextSquad.id]));
        addSubscriptionGrants(user, requestedSubscriptionTemplateIds, nextSquad.id, SUBSCRIBE_TEMPLATE_ID_SET);
        return {
          squad: normalizeSquad(nextSquad),
          becameFull: joinAs === 'passenger' && shouldNotifySquadFull({
            previousCount: previousPassengerCount,
            nextCount: nextSquad.passengers.length,
            capacity: nextSquad.capacity
          }),
          dataSnapshot: JSON.parse(JSON.stringify(data)),
          viewerOpenid: user.openid
        };
      });
      if (becameFull) {
        const recipients = Array.from(new Set(
          [...squad.passengers, ...squad.substitutes]
            .map((passenger) => passenger.openid)
            .filter(Boolean)
        ));
        recipients.forEach((userOpenid) => {
          notifySquadFull(dataSnapshot, userOpenid, squad);
        });
      }
      ok(res, publicSquad(squad, viewerOpenid));
      return;
    }

    const leaveMatch = pathname.match(/^\/api\/squads\/(\d+)\/leave$/);
    if (leaveMatch && req.method === 'POST') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const { squad, viewerOpenid } = await withWriteLock((data) => {
        const user = requireActiveUser(req, data);
        const nextSquad = findSquad(data, Number(leaveMatch[1]));
        if (!nextSquad) throw Object.assign(new Error('车队不存在'), { status: 404 });
        if (isSquadDeparted(nextSquad)) throw Object.assign(new Error('车队已发车，不支持退出'), { status: 400 });
        if (nextSquad.creatorOpenid === user.openid) throw Object.assign(new Error('发起人不能下车，请解散车队'), { status: 400 });
        const passenger = nextSquad.passengers.find((item) => item.openid === user.openid)
          || (nextSquad.substitutes || []).find((item) => item.openid === user.openid);
        if (!passenger) throw Object.assign(new Error('你不在该车队中'), { status: 400 });
        nextSquad.passengers = nextSquad.passengers.filter((item) => item.openid !== user.openid);
        nextSquad.substitutes = (nextSquad.substitutes || []).filter((item) => item.openid !== user.openid);
        syncSquadHistoryRecord(data, nextSquad);
        user.joinedSquadIds = (user.joinedSquadIds || []).filter((id) => id !== nextSquad.id);
        user.subscriptionGrants = (user.subscriptionGrants || []).filter((grant) => grant.squadId !== nextSquad.id);
        return { squad: normalizeSquad(nextSquad), viewerOpenid: user.openid };
      });
      ok(res, publicSquad(squad, viewerOpenid));
      return;
    }

    const removeMemberMatch = pathname.match(/^\/api\/squads\/(\d+)\/members\/(\d+)$/);
    if (removeMemberMatch && req.method === 'DELETE') {
      checkRateLimit(req, 'admin-write', 60, 60 * 1000);
      const { squad, viewerOpenid } = await withWriteLock((data) => {
        const admin = requireAdmin(req, data);
        const nextSquad = findSquad(data, Number(removeMemberMatch[1]));
        if (!nextSquad) throw Object.assign(new Error('车队不存在'), { status: 404 });
        if (isSquadDeparted(nextSquad)) throw Object.assign(new Error('已发车车队不支持删除成员'), { status: 400 });
        const memberId = Number(removeMemberMatch[2]);
        const member = [...nextSquad.passengers, ...(nextSquad.substitutes || [])]
          .find((item) => Number(item.id) === memberId);
        if (!member) throw Object.assign(new Error('成员不存在'), { status: 404 });
        if (isProtectedSquadLeader(nextSquad, member)) {
          throw Object.assign(new Error('不能删除车头'), { status: 400 });
        }
        nextSquad.passengers = nextSquad.passengers.filter((item) => Number(item.id) !== memberId);
        nextSquad.substitutes = (nextSquad.substitutes || []).filter((item) => Number(item.id) !== memberId);
        syncSquadHistoryRecord(data, nextSquad);
        const removedUser = data.users.find((item) => item.openid === member.openid);
        if (removedUser) {
          removedUser.joinedSquadIds = (removedUser.joinedSquadIds || []).filter((id) => id !== nextSquad.id);
          removedUser.subscriptionGrants = (removedUser.subscriptionGrants || [])
            .filter((grant) => grant.squadId !== nextSquad.id);
        }
        return { squad: normalizeSquad(nextSquad), viewerOpenid: admin.openid };
      });
      ok(res, publicSquad(squad, viewerOpenid));
      return;
    }

    const passengerMeMatch = pathname.match(/^\/api\/squads\/(\d+)\/passengers\/me$/);
    if (passengerMeMatch && req.method === 'PUT') {
      checkRateLimit(req, 'write', 30, 60 * 1000);
      const body = await parseBody(req);
      const nextNickname = text(body.nickname, '昵称', 20);
      const nextGameId = gameId(body.gameId);
      const nextRole = text(body.role || '', '角色', 16, { required: false });
      const nextNote = text(body.note || '', '备注', 80, { required: false });
      const result = await withWriteLock((data) => {
        const user = requireActiveUser(req, data);
        const squad = findSquad(data, Number(passengerMeMatch[1]));
        if (!squad) throw Object.assign(new Error('车队不存在'), { status: 404 });
        if (isRankedSquad(squad) && !nextRole) {
          throw Object.assign(new Error('排位车请填写段位/位置'), { status: 400 });
        }
        if (isSquadDeparted(squad)) throw Object.assign(new Error('车队已发车，不支持修改上车资料'), { status: 400 });
        if (![...squad.passengers, ...(squad.substitutes || [])].some((passenger) => passenger.openid === user.openid)) {
          throw Object.assign(new Error('你不在该车队中'), { status: 403 });
        }

        user.nickname = nextNickname;
        user.gameId = nextGameId;
        syncUserProfileInSquads(data, user.openid, nextNickname, nextGameId);
        const passenger = squad.passengers.find((item) => item.openid === user.openid)
          || (squad.substitutes || []).find((item) => item.openid === user.openid);
        passenger.role = nextRole;
        if (nextNote) passenger.note = nextNote;
        else delete passenger.note;
        syncSquadHistoryRecord(data, squad);

        return {
          user: publicUser(user),
          squad: publicSquad(normalizeSquad(squad), user.openid)
        };
      });
      ok(res, result);
      return;
    }

    fail(res, 404, '接口不存在');
  } catch (error) {
    console.error('[Server] request failed', {
      at: new Date().toISOString(),
      method: req.method,
      path: typeof req.url === 'string' ? req.url.split('?')[0] : '',
      status: error.status || 400,
      message: error.message || '服务器错误',
      stack: error.stack
    });
    fail(res, error.status || 400, error.message || '服务器错误');
  }
});

server.listen(PORT, () => {
  console.log(`GangWa server listening on http://localhost:${PORT}`);
});

setInterval(() => {
  runScheduledMaintenance().catch((error) => console.warn('[Maintenance] failed', error.message || error));
}, 60 * 1000).unref();

setTimeout(() => {
  runScheduledMaintenance().catch((error) => console.warn('[Maintenance] initial run failed', error.message || error));
}, 2000).unref();
