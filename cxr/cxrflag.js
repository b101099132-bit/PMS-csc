/*
 * cxrflag.js — 恢復室 CXR 紅旗提醒：左右肺野不對稱判斷（規則型）
 *
 * 只回答「左右肺野不對稱的程度」，不做診斷，永遠不輸出「正常」。
 * 純運算、不連網、不依賴外部程式庫。可在 iPhone Safari 執行（ES2017，無 import）。
 *
 * 用法：
 *   var r = cxrFlag(imageData, frame);          // 用內建參數
 *   var r = cxrFlag(imageData, frame, params);  // 用 params.json 的內容
 *
 *   imageData : canvas 的 ImageData，或 {data: RGBA 陣列, width, height}
 *               必須是已套用方向（EXIF）後、畫在 canvas 上的樣子。
 *   frame     : 對齊框，座標為佔影像寬高的比例（0–1），定義見 SPEC.md 第 3 節：
 *     { midTop:{x,y}, midBottom:{x,y}, imgLeftX, imgRightX, topY, bottomY }
 *     imgLeftX  = 影像左邊那條線 = 病人的「右」胸廓外緣
 *     imgRightX = 影像右邊那條線 = 病人的「左」胸廓外緣
 *
 * 回傳：
 *   { level: 2|1|0|9, ratio, side: 'L'|'R'|'', quality:{ok, reasons:[代碼], messages:[中文]},
 *     notes:[], features:{...}, version }
 */
(function (root) {
  'use strict';

  var DEFAULT_PARAMS = {
    version: 'v0.1-draft',
    draft: true,
    grid: { nu: 128, nv: 128 },
    // 對齊框合理性
    frame: {
      minWidthFrac: 0.30, minHeightFrac: 0.30, margin: 0.02,
      maxTiltDeg: 12,          // 中線偏離垂直
      maxHalfWidthAsym: 0.25   // |左半寬-右半寬|/(兩者和)：病人轉身或框沒對好
    },
    // 肺野取樣區（框內座標：u = -1 影像左緣(病人右) … 0 中線 … +1 影像右緣(病人左)；v = 0 上緣 … 1 下緣）
    roi: {
      uIn: 0.22, uOut: 0.90, vTop: 0.08, vBottom: 0.90,
      // 下內側排除（左側是心臟、右側是肝與下腔靜脈），兩側鏡像一致
      excludeMedialBelowV: 0.55, excludeMedialUOut: 0.50,
      bands: [[0.08, 0.35], [0.35, 0.62], [0.62, 0.90]]
    },
    // 縱膈參考帶（當作「白」的基準）
    mediastinum: { uHalf: 0.10, vTop: 0.30, vBottom: 0.90, pct: 0.90 },
    // 品質檢查界線（暫定，等訓練片校正）
    quality: {
      tooDarkP98: 60, tooDarkP50: 20,
      overClipFrac: 0.15, overP2: 190,
      minContrast: 40,
      glareClipFrac: 0.04,      // 單側肺野內 ≥ 250 的比例
      minSharpness: 0.020       // 平均 |Laplacian| ÷ 對比，256 格上計算
    },
    // 判斷（暫定，來自 2026-12-04 粗測，等訓練片重訂）
    rule: {
      aerThresh: 0.50,          // 正規化灰階低於此值算「看得到的肺」
      minAerBoth: 0.08,         // 兩側都低於此值 → 兩側都白，無法比較
      t2: 0.15, d2: 0.25,       // level 2：ratio ≤ t2 且 平均灰階差 ≥ d2
      t1: 0.40, d1: 0.12        // level 1：ratio ≤ t1 且 平均灰階差 ≥ d1
    }
  };

  var MESSAGES = {
    frame_out: '對齊框超出照片範圍，請重拍',
    frame_small: '胸廓在照片裡太小，請靠近一點再拍',
    frame_order: '對齊框的線位置不對（左右或上下顛倒），請重新對齊',
    tilt: '照片或病人歪斜太多，請把中線對齊脊椎後重拍',
    rotation: '中線兩邊寬度差太多（病人轉身或框沒對好），請重新對齊',
    too_dark: '照片太暗，請調亮螢幕或燈光後重拍',
    over_exposed: '照片過亮，請避開燈光直射後重拍',
    low_contrast: '照片太灰、對比不足，請正對螢幕重拍',
    glare: '肺野上有反光，請換角度避開反光後重拍',
    blur: '照片模糊，請拿穩後重拍',
    bad_input: '照片讀取失敗，請重拍'
  };

  function merge(base, over) {
    if (!over) return base;
    var out = {};
    for (var k in base) out[k] = base[k];
    for (var k2 in over) {
      if (over[k2] && typeof over[k2] === 'object' && !Array.isArray(over[k2]) && base[k2] && typeof base[k2] === 'object') {
        out[k2] = merge(base[k2], over[k2]);
      } else out[k2] = over[k2];
    }
    return out;
  }

  function toGray(img) {
    var w = img.width, h = img.height, d = img.data, g = new Float32Array(w * h);
    for (var i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    return g;
  }

  function sampleBilinear(g, w, h, x, y) {
    if (x < 0) x = 0; if (y < 0) y = 0; if (x > w - 1) x = w - 1; if (y > h - 1) y = h - 1;
    var x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
    var fx = x - x0, fy = y - y0;
    var a = g[y0 * w + x0], b = g[y0 * w + x1], c = g[y1 * w + x0], e = g[y1 * w + x1];
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + e * fx) * fy;
  }

  // 把框內區域重取樣成 nu × nv 的標準格（框內座標）。每格用 ss×ss 個點平均，等於先模糊再取樣。
  function resampleFrame(g, w, h, fr, nu, nv, ss) {
    var out = new Float32Array(nu * nv);
    var mx = (fr.midTop.x + fr.midBottom.x) / 2;
    var wL = mx - fr.imgLeftX, wR = fr.imgRightX - mx;
    for (var iv = 0; iv < nv; iv++) {
      for (var iu = 0; iu < nu; iu++) {
        var acc = 0;
        for (var sy = 0; sy < ss; sy++) {
          var v = (iv + (sy + 0.5) / ss) / nv;
          var yN = fr.topY + v * (fr.bottomY - fr.topY);
          // 中線在這個高度的 x（線性內插 midTop→midBottom，以 y 為參數）
          var t = (yN - fr.midTop.y) / ((fr.midBottom.y - fr.midTop.y) || 1e-6);
          var mxy = fr.midTop.x + t * (fr.midBottom.x - fr.midTop.x);
          for (var sx = 0; sx < ss; sx++) {
            var u = ((iu + (sx + 0.5) / ss) / nu) * 2 - 1;
            var xN = u < 0 ? mxy + u * wL : mxy + u * wR;
            acc += sampleBilinear(g, w, h, xN * w - 0.5, yN * h - 0.5);
          }
        }
        out[iv * nu + iu] = acc / (ss * ss);
      }
    }
    return out;
  }

  function percentile(arr, p) {
    if (!arr.length) return NaN;
    var a = Array.prototype.slice.call(arr).sort(function (x, y) { return x - y; });
    var idx = Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))));
    return a[idx];
  }

  function checkFrame(fr, P, img) {
    var r = [];
    var keys = [fr && fr.midTop && fr.midTop.x, fr && fr.midTop && fr.midTop.y, fr && fr.midBottom && fr.midBottom.x,
      fr && fr.midBottom && fr.midBottom.y, fr && fr.imgLeftX, fr && fr.imgRightX, fr && fr.topY, fr && fr.bottomY];
    for (var i = 0; i < keys.length; i++) if (typeof keys[i] !== 'number' || !isFinite(keys[i])) return ['frame_out'];
    var m = P.frame.margin;
    for (var j = 0; j < keys.length; j++) if (keys[j] < -m || keys[j] > 1 + m) { r.push('frame_out'); break; }
    var mx = (fr.midTop.x + fr.midBottom.x) / 2;
    if (!(fr.imgLeftX < mx && mx < fr.imgRightX && fr.topY < fr.bottomY && fr.midTop.y < fr.midBottom.y)) { r.push('frame_order'); return r; }
    if (fr.imgRightX - fr.imgLeftX < P.frame.minWidthFrac || fr.bottomY - fr.topY < P.frame.minHeightFrac) r.push('frame_small');
    var dx = (fr.midBottom.x - fr.midTop.x) * img.width, dy = (fr.midBottom.y - fr.midTop.y) * img.height;
    var tilt = Math.abs(Math.atan2(dx, dy)) * 180 / Math.PI;
    if (tilt > P.frame.maxTiltDeg) r.push('tilt');
    var wL = mx - fr.imgLeftX, wR = fr.imgRightX - mx;
    if (Math.abs(wL - wR) / (wL + wR) > P.frame.maxHalfWidthAsym) r.push('rotation');
    return r;
  }

  // 回傳 roi 遮罩：0 不用、1 影像左側(病人右)、2 影像右側(病人左)、3 縱膈參考帶
  function buildMasks(nu, nv, P) {
    var m = new Uint8Array(nu * nv), R = P.roi, M = P.mediastinum;
    for (var iv = 0; iv < nv; iv++) {
      var v = (iv + 0.5) / nv;
      for (var iu = 0; iu < nu; iu++) {
        var u = ((iu + 0.5) / nu) * 2 - 1, au = Math.abs(u), k = iv * nu + iu;
        if (au <= M.uHalf && v >= M.vTop && v <= M.vBottom) { m[k] = 3; continue; }
        if (au < R.uIn || au > R.uOut || v < R.vTop || v > R.vBottom) continue;
        if (v > R.excludeMedialBelowV && au < R.excludeMedialUOut) continue;
        m[k] = u < 0 ? 1 : 2;
      }
    }
    return m;
  }

  function sharpness(g, w, h, fr, contrast) {
    // 在 256×256 的框內格上算平均 |Laplacian|，用對比正規化
    var n = 256, c = resampleFrame(g, w, h, fr, n, n, 1), s = 0, cnt = 0;
    for (var y = 1; y < n - 1; y++) for (var x = 1; x < n - 1; x++) {
      var k = y * n + x;
      s += Math.abs(4 * c[k] - c[k - 1] - c[k + 1] - c[k - n] - c[k + n]); cnt++;
    }
    return (s / cnt) / Math.max(contrast, 1);
  }

  function cxrFlag(imageData, frame, params) {
    var P = merge(DEFAULT_PARAMS, params);
    var res = { level: 9, ratio: null, side: '', quality: { ok: false, reasons: [], messages: [] }, notes: [], features: {}, version: P.version };
    if (P.draft) res.notes.push('草稿版本：門檻尚未以訓練片校正，不可用於臨床提醒');
    function fail(codes) {
      res.quality.reasons = codes;
      res.quality.messages = codes.map(function (c) { return MESSAGES[c] || c; });
      res.level = 9; return res;
    }
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) return fail(['bad_input']);

    var fcodes = checkFrame(frame, P, imageData);
    if (fcodes.length) return fail(fcodes);

    var w = imageData.width, h = imageData.height, g = toGray(imageData);
    var nu = P.grid.nu, nv = P.grid.nv;
    var grid = resampleFrame(g, w, h, frame, nu, nv, 2);
    var mask = buildMasks(nu, nv, P);

    // 整體亮度與對比（框內全部）
    var p2 = percentile(grid, 0.02), p50 = percentile(grid, 0.50), p98 = percentile(grid, 0.98);
    var clip = 0; for (var i = 0; i < grid.length; i++) if (grid[i] >= 250) clip++;
    var clipFrac = clip / grid.length, Q = P.quality, codes = [];
    if (p98 < Q.tooDarkP98 || p50 < Q.tooDarkP50) codes.push('too_dark');
    if (clipFrac > Q.overClipFrac || p2 > Q.overP2) codes.push('over_exposed');
    if (p98 - p2 < Q.minContrast) codes.push('low_contrast');

    // 分側取值
    var sideVals = { 1: [], 2: [] }, med = [], clipSide = { 1: 0, 2: 0 };
    var bandVals = [];
    for (var b = 0; b < P.roi.bands.length; b++) bandVals.push({ 1: [], 2: [] });
    for (var iv = 0; iv < nv; iv++) {
      var v = (iv + 0.5) / nv;
      for (var iu = 0; iu < nu; iu++) {
        var k = iv * nu + iu, mk = mask[k], val = grid[k];
        if (mk === 3) med.push(val);
        else if (mk === 1 || mk === 2) {
          sideVals[mk].push(val);
          if (val >= 250) clipSide[mk]++;
          for (var bb = 0; bb < P.roi.bands.length; bb++) {
            var bd = P.roi.bands[bb];
            if (v >= bd[0] && v < bd[1]) bandVals[bb][mk].push(val);
          }
        }
      }
    }
    var glareL = clipSide[1] / Math.max(sideVals[1].length, 1), glareR = clipSide[2] / Math.max(sideVals[2].length, 1);
    if (Math.max(glareL, glareR) > Q.glareClipFrac) codes.push('glare');

    var sharp = sharpness(g, w, h, frame, p98 - p2);
    if (sharp < Q.minSharpness) codes.push('blur');

    res.features = { p2: p2, p50: p50, p98: p98, clipFrac: clipFrac, glareImgLeft: glareL, glareImgRight: glareR, sharpness: sharp };
    if (codes.length) return fail(codes);

    // 正規化：最暗的肺 = 0，縱膈（白的基準）= 1
    var both = sideVals[1].concat(sideVals[2]);
    var lo = percentile(both, 0.02), hi = percentile(med, P.mediastinum.pct);
    if (!(hi - lo > Q.minContrast * 0.5)) return fail(['low_contrast']);
    function norm(x) { return (x - lo) / (hi - lo); }
    function stats(arr) {
      var n = arr.length, s = 0, aer = 0;
      for (var i2 = 0; i2 < n; i2++) { var z = norm(arr[i2]); s += z; if (z < P.rule.aerThresh) aer++; }
      return { mean: n ? s / n : NaN, aer: n ? aer / n : NaN, n: n };
    }
    var sR = stats(sideVals[1]); // 影像左 = 病人右
    var sL = stats(sideVals[2]); // 影像右 = 病人左
    var bands = bandVals.map(function (bv) { var a = stats(bv[1]), c = stats(bv[2]); return { R: a, L: c }; });

    var maxA = Math.max(sR.aer, sL.aer), minA = Math.min(sR.aer, sL.aer);
    var ratio = maxA > 0 ? minA / maxA : 1;
    var whiteSide = sR.aer < sL.aer ? 'R' : 'L';
    var meanDiff = whiteSide === 'R' ? sR.mean - sL.mean : sL.mean - sR.mean;

    res.quality.ok = true;
    res.ratio = Math.round(ratio * 1000) / 1000;
    res.features.R = sR; res.features.L = sL; res.features.bands = bands;
    res.features.meanDiff = meanDiff; res.features.lo = lo; res.features.hi = hi;

    if (maxA < P.rule.minAerBoth) {
      res.level = 0; res.side = '';
      res.notes.push('兩側肺野都偏白，無法比較左右');
      return res;
    }
    var Rr = P.rule;
    if (ratio <= Rr.t2 && meanDiff >= Rr.d2) res.level = 2;
    else if (ratio <= Rr.t1 && meanDiff >= Rr.d1) res.level = 1;
    else res.level = 0;
    res.side = res.level > 0 ? whiteSide : '';
    return res;
  }

  cxrFlag.DEFAULT_PARAMS = DEFAULT_PARAMS;
  cxrFlag.MESSAGES = MESSAGES;
  cxrFlag._internal = { resampleFrame: resampleFrame, buildMasks: buildMasks, toGray: toGray, checkFrame: checkFrame };

  if (typeof module === 'object' && module.exports) module.exports = cxrFlag;
  else root.cxrFlag = cxrFlag;
})(typeof self !== 'undefined' ? self : this);
