#!/usr/bin/env node
/*
 * 拍刻 · 零依赖局域网手机访问服务
 * 运行：node tools/phone-server.cjs
 * 仅提供应用所需文件，不暴露项目里的其它内容；按 Ctrl+C 停止。
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.resolve(__dirname, '..');
const HOST = process.env.HOST || '0.0.0.0';
const START_PORT = Number(process.env.PORT) || 8080;
const MAX_PORT_TRIES = 12;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function isAppFile(relativePath) {
  const normalized = relativePath.split(path.sep).join('/');
  return normalized === 'index.html'
    || normalized === 'manifest.webmanifest'
    || normalized === 'sw.js'
    || normalized.startsWith('css/')
    || normalized.startsWith('js/')
    || normalized.startsWith('assets/');
}

function sendText(res, status, text, extraHeaders) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, '仅支持 GET / HEAD', { Allow: 'GET, HEAD' });
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (_error) {
    sendText(res, 400, '请求地址无效');
    return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';

  const filePath = path.resolve(ROOT, `.${pathname}`);
  const relativePath = path.relative(ROOT, filePath);
  if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath) || !isAppFile(relativePath)) {
    sendText(res, 404, '未找到');
    return;
  }

  fs.stat(filePath, (statError, stat) => {
    if (statError || !stat.isFile()) {
      sendText(res, 404, '未找到');
      return;
    }
    fs.readFile(filePath, (readError, data) => {
      if (readError) {
        sendText(res, 500, '读取文件失败');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': data.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      };
      res.writeHead(200, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(data);
    });
  });
});

function localAddresses() {
  const result = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      const family = entry.family === 'IPv4' || entry.family === 4;
      if (family && !entry.internal) result.push(entry.address);
    }
  }
  return Array.from(new Set(result));
}

function printReady(port) {
  const localUrl = `http://127.0.0.1:${port}/`;
  const addresses = localAddresses();
  const line = '─'.repeat(60);
  console.log(`\n${line}`);
  console.log('拍刻 · 手机访问服务已启动');
  console.log(line);
  console.log(`电脑本机：  ${localUrl}`);
  if (addresses.length > 0) {
    console.log('\n手机与电脑连接同一个 Wi-Fi 后，在手机浏览器打开：');
    for (const address of addresses) console.log(`  http://${address}:${port}/`);
  } else {
    console.log('\n没有检测到局域网 IPv4 地址。请先让电脑连上 Wi-Fi 或路由器网络。');
  }
  console.log('\n请保持这个窗口开启；按 Ctrl+C 即可停止。');
  console.log('提示：如果手机打不开，请允许 Windows 防火墙的「专用网络」访问，并关闭路由器的 AP 隔离。');
  console.log('提示：局域网 HTTP 适合临时访问；如需“安装到主屏幕并离线启动”，请按 README 部署到 HTTPS 静态网站。');
  console.log(`${line}\n`);
}

function listen(port, triesLeft) {
  const onError = (error) => {
    if (error && error.code === 'EADDRINUSE' && triesLeft > 0) {
      console.log(`端口 ${port} 已被占用，尝试 ${port + 1} …`);
      listen(port + 1, triesLeft - 1);
      return;
    }
    console.error(`无法启动服务：${error.message || error}`);
    process.exit(1);
  };
  server.once('error', onError);
  server.listen(port, HOST, () => {
    server.removeListener('error', onError);
    printReady(port);
  });
}

process.on('SIGINT', () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 300).unref();
});

listen(START_PORT, MAX_PORT_TRIES);
