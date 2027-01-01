/* Sky-StarOS 统一文件系统 API：网页版使用 localStorage 虚拟文件系统，Electron 版通过 preload IPC 访问真实本地目录 */
(function (global) {
  'use strict';

  var VFS_KEY = 'xc_vfs_v1';
  var OLD_FILES_KEY = 'xcFiles';
  var MAX_FILE_SIZE = 1024 * 1024;
  var DEFAULT_HOME = '/home/xiaochen';

  function fsError(code, message) {
    var err = new Error(message || code);
    err.code = code || 'fs_error';
    return err;
  }

  function normalizePath(input, base) {
    var raw = typeof input === 'string' ? input.trim() : '';
    if (!raw) raw = base || '/';
    raw = raw.replace(/\\/g, '/');
    if (raw.charAt(0) !== '/') {
      var b = base && base.charAt(0) === '/' ? base : '/';
      raw = (b === '/' ? '' : b) + '/' + raw;
    }
    var parts = raw.split('/');
    var stack = [];
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part || part === '.') continue;
      if (part === '..') {
        if (stack.length) stack.pop();
        continue;
      }
      stack.push(part);
    }
    return '/' + stack.join('/');
  }

  function parentPath(input) {
    var p = normalizePath(input);
    if (p === '/') return null;
    var idx = p.lastIndexOf('/');
    return idx <= 0 ? '/' : p.slice(0, idx);
  }

  function baseName(input) {
    var p = normalizePath(input);
    if (p === '/') return '/';
    return p.slice(p.lastIndexOf('/') + 1);
  }

  function joinPath() {
    var parts = [];
    for (var i = 0; i < arguments.length; i++) {
      if (arguments[i] !== undefined && arguments[i] !== null && arguments[i] !== '') {
        parts.push(String(arguments[i]));
      }
    }
    return normalizePath(parts.join('/'), '/');
  }

  function byteLength(text) {
    try {
      return new TextEncoder().encode(text).length;
    } catch (e) {
      return String(text).length;
    }
  }

  // ---------- 网页版虚拟文件系统 ----------

  function createDefaultVfs() {
    var now = Date.now();
    var nodes = {};
    function addDir(p) {
      nodes[p] = { type: 'dir', content: '', ctime: now, mtime: now };
    }
    function addFile(p, content) {
      nodes[p] = { type: 'file', content: content, ctime: now, mtime: now };
    }
    addDir('/');
    addDir('/home');
    addDir('/home/xiaochen');
    addDir('/home/xiaochen/Desktop');
    addDir('/home/xiaochen/Documents');
    addDir('/home/xiaochen/Downloads');
    addDir('/apps');
    addDir('/tmp');
    addFile(
      '/home/xiaochen/README.txt',
      'Welcome to Sky-StarOS!\n\n这是网页版虚拟文件系统。\n可以在“文件资源管理器”或“命令提示符”中新建、编辑文件。\nElectron 桌面版可在文件资源管理器中选择本地根目录后读写真实文件。\n'
    );
    addFile('/home/xiaochen/Documents/notes.txt', '示例笔记：\n- 购物清单\n- 待办事项\n');
    addFile('/apps/README.txt', 'Sky-StarOS 应用目录（虚拟）。\n');

    // 兼容旧版 XC Files 的 xcFiles 数据
    try {
      var oldRaw = global.localStorage.getItem(OLD_FILES_KEY);
      var oldList = oldRaw ? JSON.parse(oldRaw) : null;
      if (Array.isArray(oldList)) {
        oldList.forEach(function (item, index) {
          if (!item || typeof item.name !== 'string') return;
          var safeName = item.name.replace(/[\/\\]/g, '_').trim() || ('file_' + index);
          var p = '/home/xiaochen/' + safeName;
          if (nodes[p]) return;
          var t = Number(item.time);
          if (!Number.isFinite(t)) t = now;
          if (item.type === 'folder') {
            nodes[p] = { type: 'dir', content: '', ctime: t, mtime: t };
          } else {
            nodes[p] = {
              type: 'file',
              content: typeof item.content === 'string' ? item.content : '',
              ctime: t,
              mtime: t
            };
          }
        });
      }
    } catch (e) {}

    return { nodes: nodes };
  }

  function loadVfs() {
    var data = null;
    try {
      var raw = global.localStorage.getItem(VFS_KEY);
      data = raw ? JSON.parse(raw) : null;
    } catch (e) {
      data = null;
    }
    if (!data || typeof data !== 'object' || !data.nodes || typeof data.nodes !== 'object') {
      data = createDefaultVfs();
      saveVfs(data);
    }
    if (!data.nodes['/']) {
      data.nodes['/'] = { type: 'dir', content: '', ctime: Date.now(), mtime: Date.now() };
      saveVfs(data);
    }
    return data;
  }

  function saveVfs(data) {
    try {
      global.localStorage.setItem(VFS_KEY, JSON.stringify(data));
    } catch (e) {
      throw fsError('storage_full', '保存失败：浏览器存储空间不足');
    }
  }

  async function listVirtual(path) {
    var p = normalizePath(path);
    var data = loadVfs();
    var node = data.nodes[p];
    if (!node) throw fsError('not_found', '路径不存在：' + p);
    if (node.type !== 'dir') throw fsError('not_directory', '不是目录：' + p);
    var entries = [];
    Object.keys(data.nodes).forEach(function (key) {
      if (key === '/') return;
      if (parentPath(key) !== p) return;
      var n = data.nodes[key];
      entries.push({
        name: baseName(key),
        path: key,
        type: n.type === 'dir' ? 'dir' : 'file',
        size: n.type === 'file' ? byteLength(n.content || '') : 0,
        mtime: n.mtime || n.ctime || 0
      });
    });
    entries.sort(function (a, b) {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh');
    });
    return entries;
  }

  async function readVirtual(path) {
    var p = normalizePath(path);
    var data = loadVfs();
    var node = data.nodes[p];
    if (!node) throw fsError('not_found', '文件不存在：' + p);
    if (node.type !== 'file') throw fsError('is_directory', '这是一个文件夹：' + p);
    return node.content || '';
  }

  async function writeVirtual(path, content) {
    var p = normalizePath(path);
    if (p === '/') throw fsError('cannot_write_root', '不能修改根目录');
    var data = loadVfs();
    var parent = parentPath(p);
    var pn = data.nodes[parent];
    if (!pn) throw fsError('parent_not_found', '父目录不存在：' + parent);
    if (pn.type !== 'dir') throw fsError('not_directory', '父路径不是目录：' + parent);
    var existing = data.nodes[p];
    if (existing && existing.type === 'dir') throw fsError('is_directory', '目标是文件夹：' + p);
    var text = content === undefined || content === null ? '' : String(content);
    if (byteLength(text) > MAX_FILE_SIZE) throw fsError('file_too_large', '文件内容过大（最大 1MB）');
    var now = Date.now();
    data.nodes[p] = {
      type: 'file',
      content: text,
      ctime: existing ? (existing.ctime || now) : now,
      mtime: now
    };
    saveVfs(data);
    return { ok: true, path: p };
  }

  async function mkdirVirtual(path, options) {
    var recursive = !!(options && options.recursive);
    var p = normalizePath(path);
    var data = loadVfs();
    if (data.nodes[p]) {
      if (data.nodes[p].type === 'dir' && recursive) return { ok: true, path: p };
      throw fsError('already_exists', '已存在：' + p);
    }
    var parent = parentPath(p);
    if (!parent) throw fsError('invalid_path', '路径无效');
    if (!recursive) {
      var pn = data.nodes[parent];
      if (!pn) throw fsError('parent_not_found', '父目录不存在：' + parent);
      if (pn.type !== 'dir') throw fsError('not_directory', '父路径不是目录：' + parent);
      var t = Date.now();
      data.nodes[p] = { type: 'dir', content: '', ctime: t, mtime: t };
      saveVfs(data);
      return { ok: true, path: p };
    }
    var cur = p;
    var missing = [];
    while (cur && cur !== '/') {
      if (data.nodes[cur]) break;
      missing.unshift(cur);
      cur = parentPath(cur);
    }
    if (data.nodes[cur] && data.nodes[cur].type !== 'dir') {
      throw fsError('not_directory', '父路径不是目录：' + cur);
    }
    var now = Date.now();
    missing.forEach(function (m) {
      data.nodes[m] = { type: 'dir', content: '', ctime: now, mtime: now };
    });
    saveVfs(data);
    return { ok: true, path: p };
  }

  async function removeVirtual(path, options) {
    var recursive = !!(options && options.recursive);
    var p = normalizePath(path);
    if (p === '/') throw fsError('forbidden', '不能删除根目录');
    var data = loadVfs();
    var node = data.nodes[p];
    if (!node) throw fsError('not_found', '路径不存在：' + p);
    if (node.type === 'dir') {
      var children = Object.keys(data.nodes).filter(function (k) {
        return k !== p && k.indexOf(p + '/') === 0;
      });
      if (children.length && !recursive) throw fsError('not_empty', '目录不为空：' + p);
      Object.keys(data.nodes).forEach(function (k) {
        if (k === p || k.indexOf(p + '/') === 0) delete data.nodes[k];
      });
    } else {
      delete data.nodes[p];
    }
    saveVfs(data);
    return { ok: true, path: p };
  }

  async function renameVirtual(oldPath, newPath) {
    var from = normalizePath(oldPath);
    var to = normalizePath(newPath);
    if (from === '/') throw fsError('forbidden', '不能重命名根目录');
    if (from === to) return { ok: true, path: to };
    var data = loadVfs();
    var node = data.nodes[from];
    if (!node) throw fsError('not_found', '路径不存在：' + from);
    var toParent = parentPath(to);
    if (!toParent) throw fsError('invalid_path', '目标路径无效');
    var tp = data.nodes[toParent];
    if (!tp) throw fsError('parent_not_found', '目标父目录不存在：' + toParent);
    if (tp.type !== 'dir') throw fsError('not_directory', '目标父路径不是目录：' + toParent);
    if (data.nodes[to]) throw fsError('already_exists', '目标已存在：' + to);
    if (node.type === 'dir' && to.indexOf(from + '/') === 0) {
      throw fsError('invalid_move', '不能移动到自身子目录');
    }
    var moving = Object.keys(data.nodes).filter(function (k) {
      return k === from || k.indexOf(from + '/') === 0;
    });
    moving.forEach(function (k) {
      var newKey = k === from ? to : to + k.slice(from.length);
      if (data.nodes[newKey]) throw fsError('already_exists', '目标已存在：' + newKey);
    });
    var snapshot = moving.map(function (k) {
      return {
        oldKey: k,
        newKey: k === from ? to : to + k.slice(from.length),
        value: data.nodes[k]
      };
    });
    snapshot.forEach(function (item) { delete data.nodes[item.oldKey]; });
    snapshot.forEach(function (item) { data.nodes[item.newKey] = item.value; });
    saveVfs(data);
    return { ok: true, path: to };
  }

  async function copyVirtual(src, dest) {
    var from = normalizePath(src);
    var to = normalizePath(dest);
    if (from === to) throw fsError('same_path', '源路径与目标路径相同');
    var data = loadVfs();
    var node = data.nodes[from];
    if (!node) throw fsError('not_found', '源路径不存在：' + from);
    if (data.nodes[to]) throw fsError('already_exists', '目标已存在：' + to);
    var toParent = parentPath(to);
    if (!toParent) throw fsError('invalid_path', '目标路径无效');
    var tp = data.nodes[toParent];
    if (!tp) throw fsError('parent_not_found', '目标父目录不存在：' + toParent);
    if (tp.type !== 'dir') throw fsError('not_directory', '目标父路径不是目录：' + toParent);
    if (node.type === 'dir' && to.indexOf(from + '/') === 0) {
      throw fsError('invalid_copy', '不能复制到自身子目录');
    }
    var now = Date.now();
    if (node.type === 'file') {
      data.nodes[to] = { type: 'file', content: node.content || '', ctime: now, mtime: now };
    } else {
      var keys = Object.keys(data.nodes).filter(function (k) {
        return k === from || k.indexOf(from + '/') === 0;
      });
      keys.forEach(function (k) {
        var target = k === from ? to : to + k.slice(from.length);
        var n = data.nodes[k];
        data.nodes[target] = {
          type: n.type,
          content: n.type === 'file' ? (n.content || '') : '',
          ctime: now,
          mtime: now
        };
      });
    }
    saveVfs(data);
    return { ok: true, path: to };
  }

  async function moveVirtual(src, dest) {
    return renameVirtual(src, dest);
  }

  // ---------- Electron 真实文件系统（IPC） ----------

  var electronFs = global.skyStarFiles && global.skyStarFiles.isElectron ? global.skyStarFiles : null;

  async function callElectron(method, args) {
    if (!electronFs || typeof electronFs[method] !== 'function') {
      throw fsError('desktop_only', '该文件操作仅桌面版可用');
    }
    var res;
    try {
      res = await electronFs[method].apply(electronFs, args);
    } catch (err) {
      throw fsError('ipc_error', String((err && err.message) || err || 'IPC 调用失败'));
    }
    if (!res || res.ok === false) {
      throw fsError((res && res.error) || 'fs_error', (res && res.message) || '文件操作失败');
    }
    return res;
  }

  async function listElectron(path) {
    var res = await callElectron('list', [normalizePath(path)]);
    return Array.isArray(res.entries) ? res.entries : [];
  }

  async function readElectron(path) {
    var res = await callElectron('read', [normalizePath(path)]);
    return res.content === undefined || res.content === null ? '' : String(res.content);
  }

  async function writeElectron(path, content) {
    await callElectron('write', [normalizePath(path), content === undefined || content === null ? '' : String(content)]);
    return { ok: true, path: normalizePath(path) };
  }

  async function mkdirElectron(path, options) {
    await callElectron('mkdir', [normalizePath(path), options || {}]);
    return { ok: true, path: normalizePath(path) };
  }

  async function removeElectron(path, options) {
    await callElectron('remove', [normalizePath(path), options || {}]);
    return { ok: true, path: normalizePath(path) };
  }

  async function renameElectron(oldPath, newPath) {
    await callElectron('rename', [normalizePath(oldPath), normalizePath(newPath)]);
    return { ok: true, path: normalizePath(newPath) };
  }

  async function copyElectron(src, dest) {
    await callElectron('copy', [normalizePath(src), normalizePath(dest)]);
    return { ok: true, path: normalizePath(dest) };
  }

  async function moveElectron(src, dest) {
    await callElectron('move', [normalizePath(src), normalizePath(dest)]);
    return { ok: true, path: normalizePath(dest) };
  }

  var api = {
    isElectron: !!electronFs,
    mode: electronFs ? 'electron' : 'virtual',
    DEFAULT_HOME: DEFAULT_HOME,
    normalizePath: normalizePath,
    parentPath: parentPath,
    baseName: baseName,
    joinPath: joinPath,
    resolvePath: normalizePath,
    init: async function () {
      if (electronFs) return;
      loadVfs();
    },
    list: function (path) { return electronFs ? listElectron(path) : listVirtual(path); },
    read: function (path) { return electronFs ? readElectron(path) : readVirtual(path); },
    write: function (path, content) { return electronFs ? writeElectron(path, content) : writeVirtual(path, content); },
    mkdir: function (path, options) { return electronFs ? mkdirElectron(path, options) : mkdirVirtual(path, options); },
    remove: function (path, options) { return electronFs ? removeElectron(path, options) : removeVirtual(path, options); },
    rename: function (oldPath, newPath) { return electronFs ? renameElectron(oldPath, newPath) : renameVirtual(oldPath, newPath); },
    copy: function (src, dest) { return electronFs ? copyElectron(src, dest) : copyVirtual(src, dest); },
    move: function (src, dest) { return electronFs ? moveElectron(src, dest) : moveVirtual(src, dest); },
    getRootInfo: async function () {
      if (!electronFs) return { ok: true, isElectron: false, root: '/', mode: 'virtual' };
      return callElectron('getRootInfo', []);
    },
    chooseRoot: async function () {
      if (!electronFs) throw fsError('desktop_only', '选择本地根目录仅桌面版可用');
      var res = await callElectron('chooseRoot', []);
      return res;
    },
    execCommand: async function (command) {
      if (!electronFs) throw fsError('desktop_only', '真实系统命令仅桌面版可用');
      var res = await callElectron('execCommand', [String(command || '')]);
      return res;
    }
  };

  global.SkyFS = api;
})(window);
