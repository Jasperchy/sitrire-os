/* Sky-StarOS 统一账号辅助脚本：token 存 localStorage，并通过 .airplanewar.dpdns.org cookie 跨子域共享 */
(function (global) {
  'use strict';

  var API_BASE = 'https://api.airplanewar.dpdns.org';
  try {
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
      API_BASE = 'http://127.0.0.1:8787';
    }
  } catch (e) {}
  var TOKEN_KEY = 'xc_auth_token';
  var USER_KEY = 'xc_auth_user';
  var TOKEN_COOKIE = 'xc_auth_token';
  var LEGACY_USER_KEY = 'xc_user_id';

  function sharedCookieSuffix() {
    try {
      var host = location.hostname;
      if (host === 'airplanewar.dpdns.org' || /\.airplanewar\.dpdns\.org$/.test(host)) {
        return '; domain=.airplanewar.dpdns.org';
      }
    } catch (e) {}
    return '';
  }

  function readCookie(name) {
    try {
      var match = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
      return match ? decodeURIComponent(match[1]) : '';
    } catch (e) {
      return '';
    }
  }

  function writeCookie(name, value, maxAge) {
    try {
      document.cookie = name + '=' + encodeURIComponent(value) +
        '; path=/; max-age=' + maxAge + '; SameSite=Lax' + sharedCookieSuffix();
    } catch (e) {}
  }

  function clearCookie(name) {
    try {
      document.cookie = name + '=; path=/; max-age=0; SameSite=Lax' + sharedCookieSuffix();
    } catch (e) {}
  }

  function getToken() {
    var token = readCookie(TOKEN_COOKIE);
    if (token) {
      try {
        if (localStorage.getItem(TOKEN_KEY) !== token) localStorage.setItem(TOKEN_KEY, token);
      } catch (e) {}
      return token;
    }
    try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) {}
    return token;
  }

  function getUser() {
    try {
      var raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveUser(user) {
    try {
      if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
      else localStorage.removeItem(USER_KEY);
    } catch (e) {}
  }

  function setAuth(token, user) {
    try { localStorage.setItem(TOKEN_KEY, token); } catch (e) {}
    writeCookie(TOKEN_COOKIE, token, 2592000);
    saveUser(user);
  }

  function clearAuth() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch (e) {}
    clearCookie(TOKEN_COOKIE);
  }

  /* 旧匿名 userId，用于注册/登录时把匿名余额迁移到新账号 */
  function readLegacyUserId() {
    var id = '';
    try { id = localStorage.getItem(LEGACY_USER_KEY) || ''; } catch (e) {}
    if (!id) id = readCookie(LEGACY_USER_KEY);
    return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : '';
  }

  function authHeaders(extra) {
    var headers = Object.assign({ Accept: 'application/json' }, extra || {});
    var token = getToken();
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return headers;
  }

  async function request(path, options) {
    var opts = options || {};
    var headers = authHeaders(opts.headers || {});
    if (opts.body) headers['Content-Type'] = 'application/json';
    var response;
    try {
      response = await fetch(API_BASE + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body,
      });
    } catch (e) {
      throw Object.assign(new Error('network_error'), { status: 0, data: null });
    }
    var data = null;
    try { data = await response.json(); } catch (e) {}
    if (!response.ok) {
      if (response.status === 401 && !opts.keepAuth) clearAuth();
      throw Object.assign(new Error((data && data.error) || ('HTTP ' + response.status)), {
        status: response.status,
        data: data,
      });
    }
    return data;
  }

  function isAdmin() {
    if (!getToken()) return false;
    var user = getUser() || {};
    var nick = String(user.nickname || '').toLowerCase();
    return !!(user.is_admin || user.isAdmin || nick === 'xiaochen');
  }

  function remember(data) {
    var adminFlag = !!(data && (data.is_admin || (data.user && data.user.is_admin)));
    setAuth(data.token, {
      userId: data.userId,
      nickname: data.nickname,
      plane_coins: data.plane_coins,
      xc_coins: data.xc_coins,
      is_admin: adminFlag,
    });
    return data;
  }

  async function register(nickname, password, confirmPassword) {
    var body = { nickname: nickname, password: password, confirmPassword: confirmPassword };
    var legacy = readLegacyUserId();
    if (legacy) body.legacyUserId = legacy;
    var data = await request('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(body),
      keepAuth: true,
    });
    return remember(data);
  }

  async function login(nickname, password) {
    var body = { nickname: nickname, password: password };
    var legacy = readLegacyUserId();
    if (legacy) body.legacyUserId = legacy;
    var data = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
      keepAuth: true,
    });
    return remember(data);
  }

  async function me() {
    if (!getToken()) return null;
    var data = await request('/api/auth/me');
    var existing = getUser() || {};
    saveUser({
      userId: data.userId,
      nickname: data.nickname,
      plane_coins: data.plane_coins,
      xc_coins: data.xc_coins,
      is_admin: !!(data.is_admin || (data.user && data.user.is_admin) || existing.is_admin || existing.isAdmin),
    });
    return data;
  }

  async function logout() {
    try {
      if (getToken()) await request('/api/auth/logout', { method: 'POST', keepAuth: true });
    } catch (e) {}
    clearAuth();
  }

  function errorText(error) {
    var code = (error && error.message) || '';
    var map = {
      network_error: '网络连接失败，请稍后重试',
      invalid_json: '请求格式错误',
      invalid_nickname: '昵称需为 2-20 个字符',
      invalid_password: '密码需为 6-64 个字符',
      password_mismatch: '两次输入的密码不一致',
      nickname_taken: '该昵称已被注册',
      invalid_credentials: '昵称或密码错误',
      unauthorized: '请先登录',
      insufficient_plane_coins: '飞机币不足',
      insufficient_xc_coins: 'XC 币不足',
      product_not_found: '商品不存在',
    };
    return map[code] || ('操作失败：' + (code || '未知错误'));
  }

  global.XCAuth = {
    API_BASE: API_BASE,
    getToken: getToken,
    getUser: getUser,
    isLoggedIn: function () { return !!getToken(); },
    isAdmin: isAdmin,
    register: register,
    login: login,
    logout: logout,
    me: me,
    request: request,
    authHeaders: authHeaders,
    errorText: errorText,
    readLegacyUserId: readLegacyUserId,
  };
})(window);
