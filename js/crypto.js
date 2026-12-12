/* 纯浏览器 AES-128-ECB 解密 + 图片还原。
   线上响应 = hex(AES-128-ECB(PKCS7(utf8 JSON)))，密钥硬编码于 libapp.so；
   线上图片 = 每字节 -0x12（ImageUtils::decryptData 的 sub w4, w5, #0x12）。
   Web Crypto 不提供 ECB，所以这里自带实现。SBOX 由已验证的 Python 实现注入。 */
(function (global) {
  "use strict";
  var SBOX = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
  ];
  var INV = new Uint8Array(256);
  for (var i = 0; i < 256; i++) INV[SBOX[i]] = i;
  var RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36];

  function xt(a) { a <<= 1; return (a & 0x100) ? ((a ^ 0x1B) & 0xFF) : (a & 0xFF); }
  function mul(a, b) { var r = 0; for (var i = 0; i < 8; i++) { if ((b >> i) & 1) r ^= a; a = xt(a); } return r; }

  function expandKey(key) {
    var w = [], i, j, t;
    for (i = 0; i < 4; i++) w.push([key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]]);
    for (i = 4; i < 44; i++) {
      t = w[i - 1].slice();
      if (i % 4 === 0) {
        t = [t[1], t[2], t[3], t[0]];
        t = [SBOX[t[0]], SBOX[t[1]], SBOX[t[2]], SBOX[t[3]]];
        t[0] ^= RCON[i / 4 - 1];
      }
      w.push([w[i - 4][0] ^ t[0], w[i - 4][1] ^ t[1], w[i - 4][2] ^ t[2], w[i - 4][3] ^ t[3]]);
    }
    var rk = [];
    for (var rnd = 0; rnd < 11; rnd++) {
      var o = new Uint8Array(16);
      for (j = 0; j < 4; j++) for (var q = 0; q < 4; q++) o[4 * j + q] = w[rnd * 4 + j][q];
      rk.push(o);
    }
    return rk;
  }

  function decBlock(s, rk) {
    var rnd, i, t, a0, a1, a2, a3, c, r;
    for (i = 0; i < 16; i++) s[i] ^= rk[10][i];
    for (rnd = 9; rnd >= 1; rnd--) {
      t = new Uint8Array(s);
      for (r = 1; r < 4; r++) for (c = 0; c < 4; c++) s[r + 4 * c] = t[r + 4 * ((c - r) & 3)];
      for (i = 0; i < 16; i++) s[i] = INV[s[i]];
      for (i = 0; i < 16; i++) s[i] ^= rk[rnd][i];
      for (c = 0; c < 4; c++) {
        a0 = s[4 * c]; a1 = s[4 * c + 1]; a2 = s[4 * c + 2]; a3 = s[4 * c + 3];
        s[4 * c] = mul(a0, 14) ^ mul(a1, 11) ^ mul(a2, 13) ^ mul(a3, 9);
        s[4 * c + 1] = mul(a0, 9) ^ mul(a1, 14) ^ mul(a2, 11) ^ mul(a3, 13);
        s[4 * c + 2] = mul(a0, 13) ^ mul(a1, 9) ^ mul(a2, 14) ^ mul(a3, 11);
        s[4 * c + 3] = mul(a0, 11) ^ mul(a1, 13) ^ mul(a2, 9) ^ mul(a3, 14);
      }
    }
    t = new Uint8Array(s);
    for (r = 1; r < 4; r++) for (c = 0; c < 4; c++) s[r + 4 * c] = t[r + 4 * ((c - r) & 3)];
    for (i = 0; i < 16; i++) s[i] = INV[s[i]];
    for (i = 0; i < 16; i++) s[i] ^= rk[0][i];
    return s;
  }

  function hexToBytes(h) {
    h = String(h).replace(/[^0-9a-fA-F]/g, "");
    var n = Math.floor(h.length / 2), o = new Uint8Array(n);
    for (var i = 0; i < n; i++) o[i] = parseInt(h.substr(i * 2, 2), 16);
    return o;
  }

  function ecbDecrypt(ct, key) {
    var rk = expandKey(key), out = new Uint8Array(Math.floor(ct.length / 16) * 16);
    var b = new Uint8Array(16);
    for (var i = 0; i + 16 <= ct.length; i += 16) {
      b.set(ct.subarray(i, i + 16));
      decBlock(b, rk);
      out.set(b, i);
    }
    return out;
  }

  function unpad(b) {
    if (!b.length) return b;
    var p = b[b.length - 1];
    if (p >= 1 && p <= 16) {
      for (var i = 0; i < p; i++) if (b[b.length - 1 - i] !== p) return b;
      return b.subarray(0, b.length - p);
    }
    return b;
  }

  var KEY = new Uint8Array(16);
  "vogihzs6eu71kbc5".split("").forEach(function (ch, i) { KEY[i] = ch.charCodeAt(0); });

  function looksHex(s) { return /^[0-9a-fA-F]{32,}$/.test(String(s).trim()); }

  /* 响应体 -> JSON 对象；非 hex 视为明文错误页直接 JSON.parse */
  function decodeBody(text) {
    var t = String(text == null ? "" : text).trim();
    if (!looksHex(t)) { try { return JSON.parse(t); } catch (e) { return { code: 500, msg: t.slice(0, 200), data: null }; } }
    var bytes = unpad(ecbDecrypt(hexToBytes(t), KEY));
    var json = new TextDecoder("utf-8").decode(bytes);
    try { return JSON.parse(json); } catch (e) { return { code: 500, msg: "decrypt-json-fail", data: null, _raw: json.slice(0, 200) }; }
  }

  /* 图片：整图每字节 -0x12 还原（上游 jpg/webp 全部按此存储） */
  function descramble(buf) {
    var u = new Uint8Array(buf);
    for (var i = 0; i < u.length; i++) u[i] = (u[i] - 0x12) & 0xFF;
    return u;
  }
  function imageMagicOk(u) {
    if (u.length < 4) return false;
    if (u[0] === 0xFF && u[1] === 0xD8 && u[2] === 0xFF) return true;                 // jpg
    if (u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4E && u[3] === 0x47) return true; // png
    if (u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46) return true; // riff/webp
    if (u[0] === 0x47 && u[1] === 0x49 && u[2] === 0x46) return true;                  // gif
    return false;
  }
  /* 音频：上游听书音频同样整段 +0x12 混淆；识别 ftyp/mp3/wav/ogg magic 决定要不要还原 */
  function mediaMagicOk(u) {
    if (!u || u.length < 8) return false;
    if (u[4] === 0x66 && u[5] === 0x74 && u[6] === 0x79 && u[7] === 0x70) return true; // ftyp mp4/m4a
    if (u[0] === 0x49 && u[1] === 0x44 && u[2] === 0x33) return true;                    // ID3 mp3
    if (u[0] === 0xFF && (u[1] & 0xE0) === 0xE0) return true;                            // mp3 frame sync
    if (u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46) return true;  // RIFF wav
    if (u[0] === 0x4F && u[1] === 0x67 && u[2] === 0x67) return true;                   // OGG
    return false;
  }
  function mediaMime(u) {
    if (u[4] === 0x66 && u[5] === 0x74 && u[6] === 0x79 && u[7] === 0x70) return "audio/mp4";
    if (u[0] === 0x52 && u[1] === 0x49 && u[2] === 0x46 && u[3] === 0x46) return "audio/wav";
    if (u[0] === 0x4F && u[1] === 0x67 && u[2] === 0x67) return "audio/ogg";
    return "audio/mpeg";
  }
  function decodeMediaBuf(buf) {
    var u = new Uint8Array(buf);
    if (mediaMagicOk(u)) return u;                     // 已是正常音频
    var shifted = descramble(u);
    return mediaMagicOk(shifted) ? shifted : u;         // 幂等，绝不误伤
  }
  function decodeImageBuf(buf) {
    var u = new Uint8Array(buf);
    if (imageMagicOk(u)) return u;                     // 已是正常图
    var shifted = descramble(u);
    return imageMagicOk(shifted) ? shifted : u;         // 幂等，绝不误伤
  }

  global.LK = {
    KEY: KEY, SBOX: SBOX, hexToBytes: hexToBytes, ecbDecrypt: ecbDecrypt, unpad: unpad,
    looksHex: looksHex, decodeBody: decodeBody, descramble: descramble, decodeImageBuf: decodeImageBuf,
    imageMagicOk: imageMagicOk, mediaMagicOk: mediaMagicOk, mediaMime: mediaMime, decodeMediaBuf: decodeMediaBuf
  };
})(typeof window !== "undefined" ? window : globalThis);
