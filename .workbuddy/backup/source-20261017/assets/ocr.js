/* ==========================================================================
   ocr.js —— 文字识别 + 账单信息抽取
   1) OcrEngine：用 Tesseract.js 在浏览器本地做中文 OCR（不上传图片到任何服务器）
   2) extractBill：从 OCR 文本里按规则抽取 金额 / 商户 / 日期 / 类别
   暴露为 window.ReceiptOCR
   ========================================================================== */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 一、OCR 引擎
   * 说明：tesseract.js 默认从 jsdelivr 拉取 worker / wasm 内核 / 语言模型，
   *       国内网络经常访问不了，所以这里全部显式指定并做多源降级。
   * ------------------------------------------------------------------ */

  // 主程序包（66KB），按顺序尝试
  var CDN_SCRIPTS = [
    'https://unpkg.com/tesseract.js@5.1.1/dist/tesseract.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/tesseract.min.js',
    'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'
  ];

  // worker + wasm 内核所在的资源组（与主程序包分开降级）
  var ASSET_SETS = [
    {
      workerPath: 'https://unpkg.com/tesseract.js@5.1.1/dist/worker.min.js',
      corePath: 'https://unpkg.com/tesseract.js-core@5.1.1'
    },
    {
      workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
      corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1'
    }
  ];

  // 可在引入 ocr.js 之前用 window.ReceiptOCRConfig = { langPath } 覆盖模型地址
  // （内网 / 离线部署时把模型放到自己的服务器上即可，避免外网依赖）
  var CONFIG = global.ReceiptOCRConfig || {};
  // 中文模型：fast 版仅 1.7MB（best 版 20MB，国内基本不可用）
  var LANG_PATH = CONFIG.langPath || 'https://tessdata.projectnaptha.com/4.0.0_fast';
  var LANGS = CONFIG.langs || 'chi_sim';

  var engineState = 'idle';   // idle | loading | ready | failed
  var enginePromise = null;
  var workerPromise = null;
  var logSink = null;

  /* ---------------- 状态广播 ----------------
     引擎加载要经过「脚本 → 内核(wasm) → 模型(1.7MB) → 初始化」多步，
     其中模型下载可能很慢。把每一步和百分比广播给界面，
     用户才能看出是"在动"还是"真的卡死了"。 */
  var statusListeners = [];
  var status = { phase: 'idle', text: '未开始', progress: 0, time: Date.now() };

  function setStatus(phase, text, progress) {
    status = {
      phase: phase,
      text: text,
      progress: progress == null ? 0 : progress,
      time: Date.now()
    };
    statusListeners.slice().forEach(function (fn) {
      try { fn(status); } catch (e) { /* 订阅者异常不影响引擎 */ }
    });
  }

  function onStatus(fn) {
    statusListeners.push(fn);
    try { fn(status); } catch (e) { /* ignore */ }
    return function () {
      var i = statusListeners.indexOf(fn);
      if (i >= 0) statusListeners.splice(i, 1);
    };
  }

  function getStatus() { return status; }

  // status 文案来自 tesseract.js，这里映射成中文阶段说明
  var PHASE_TEXT = {
    'loading tesseract core': '加载识别内核',
    'initializing tesseract': '初始化内核',
    'loading language traineddata': '下载中文模型',
    'loading language traineddata (from cache)': '读取本地模型',
    'initializing api': '初始化语言包',
    'recognizing text': '识别文字'
  };

  function loadScript(url) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      var timer = setTimeout(function () {
        cleanup();
        reject(new Error('加载超时'));
      }, 20000);
      function cleanup() {
        clearTimeout(timer);
        s.onload = null;
        s.onerror = null;
      }
      s.src = url;
      s.async = true;
      s.onload = function () {
        cleanup();
        if (global.Tesseract) resolve();
        else reject(new Error('脚本内容异常'));
      };
      s.onerror = function () {
        cleanup();
        reject(new Error('加载失败'));
      };
      document.head.appendChild(s);
    });
  }

  /** 加载 tesseract.js 主程序（只下 66KB，不触发模型下载） */
  function ensureEngine() {
    if (engineState === 'ready') return Promise.resolve(true);
    if (enginePromise) return enginePromise;

    engineState = 'loading';
    var p = Promise.reject(new Error('start'));
    CDN_SCRIPTS.forEach(function (url, i) {
      p = p.catch(function () {
        setStatus('script', '加载识别程序（第 ' + (i + 1) + '/' + CDN_SCRIPTS.length + ' 个源）', 0);
        return loadScript(url);
      });
    });

    enginePromise = p
      .then(function () {
        engineState = 'ready';
        return true;
      })
      .catch(function () {
        engineState = 'failed';
        enginePromise = null;
        var err = new Error('识别程序加载失败：三个 CDN 都连不上，可能是网络被拦截');
        err.stage = 'engine';
        setStatus('failed', err.message, 0);
        throw err;
      });

    return enginePromise;
  }

  function createWorkerWith(set) {
    return global.Tesseract
      .createWorker(LANGS, 1, {
        workerPath: set.workerPath,
        corePath: set.corePath,
        langPath: LANG_PATH,
        logger: function (m) {
          var prog = typeof m.progress === 'number' ? m.progress : 0;
          var phase = 'busy';
          var text = '准备中';
          switch (m.status) {
            case 'loading tesseract core': phase = 'core'; text = '加载识别内核'; break;
            case 'initializing tesseract': phase = 'core'; text = '初始化内核'; break;
            case 'loading language traineddata': phase = 'model'; text = '下载中文模型'; break;
            case 'loading language traineddata (from cache)': phase = 'model'; text = '读取本地缓存模型'; break;
            case 'initializing api': phase = 'init'; text = '初始化语言包'; break;
            case 'recognizing text': phase = 'recognize'; text = '识别文字'; break;
            default: phase = 'busy'; text = '准备中';
          }
          setStatus(phase, text, prog);

          if (typeof logSink === 'function') {
            logSink({
              phase: PHASE_TEXT[m.status] || '准备中',
              status: m.status,
              progress: prog
            });
          }
        }
      })
      .then(function (worker) {
        // PSM 4 = 单列可变字号，最贴合手机账单截图（标题大字 + 明细小字混排）。
        // 实测 PSM 6 会把大字号金额里的数字认错（48.50 → 48.20），PSM 4 正确。
        return worker
          .setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '4' })
          .then(function () { return worker; });
      });
  }

  // 连续 60 秒没有任何进度 → 判定为停滞；总时长超过 5 分钟 → 判定超时
  var STALL_TIMEOUT = 60000;
  var TOTAL_TIMEOUT = 300000;

  function buildWorker() {
    var p = Promise.reject(new Error('assets'));
    ASSET_SETS.forEach(function (set) {
      p = p.catch(function () { return createWorkerWith(set); });
    });
    return p;
  }

  /** 给 worker 创建过程套一层看门狗，避免网络卡住时无限等待 */
  function guardWorker(promise) {
    return new Promise(function (resolve, reject) {
      var startedAt = Date.now();
      var timer = setInterval(function () {
        var idle = Date.now() - status.time;
        if (idle > STALL_TIMEOUT) {
          stop();
          reject(new Error('STALL'));
        } else if (Date.now() - startedAt > TOTAL_TIMEOUT) {
          stop();
          reject(new Error('TIMEOUT'));
        }
      }, 2000);
      function stop() { clearInterval(timer); }
      promise.then(
        function (w) { stop(); resolve(w); },
        function (e) { stop(); reject(e); }
      );
    });
  }

  function ensureWorker() {
    if (workerPromise) return workerPromise;

    setStatus('worker', '准备识别内核', 0);

    workerPromise = ensureEngine()
      .then(function () { return guardWorker(buildWorker()); })
      .then(function (worker) {
        setStatus('ready', '识别引擎已就绪', 1);
        return worker;
      })
      .catch(function (err) {
        workerPromise = null; // 允许失败后重试
        var msg = err && err.message;
        var wrapped;
        if (err && err.stage === 'engine') {
          wrapped = err;
        } else if (msg === 'STALL') {
          wrapped = new Error('模型下载长时间没有进展（可能被拦截或限速）');
        } else if (msg === 'TIMEOUT') {
          wrapped = new Error('模型加载超时');
        } else {
          wrapped = new Error('识别模型加载失败：' + (msg || '未知错误'));
        }
        setStatus('failed', wrapped.message, status.progress);
        throw wrapped;
      });

    return workerPromise;
  }

  /** 提前预热（点击上传时调用，让模型下载与选图并行）；返回 Promise 便于串联 */
  function warmup() {
    return ensureWorker().catch(function () { /* 失败状态已通过 onStatus 广播 */ });
  }

  /** 重试：清掉失败的缓存状态，让下一次 ensureWorker 重新走一遍 */
  function reset() {
    workerPromise = null;
    if (engineState === 'failed') {
      engineState = 'idle';
      enginePromise = null;
    }
    setStatus('idle', '已重置，等待重试', 0);
  }

  /**
   * 识别单张图片
   * @param {string} dataUrl 图片 dataURL
   * @param {Function} onProgress 进度回调 ({phase, progress, status})
   * @returns {Promise<{text:string, confidence:number}>}
   */
  function recognize(dataUrl, onProgress) {
    logSink = onProgress || null;
    return ensureWorker()
      .then(function (worker) {
        return worker.recognize(dataUrl);
      })
      .then(function (res) {
        var data = (res && res.data) || {};
        return {
          text: data.text || '',
          confidence: typeof data.confidence === 'number' ? data.confidence : 0
        };
      })
      .finally(function () { logSink = null; });
  }

  function isReady() { return engineState === 'ready'; }
  function getState() { return engineState; }

  /* ------------------------------------------------------------------ *
   * 二、文本归一化
   * ------------------------------------------------------------------ */

  // 全角字符转半角（0-9、：、．等），避免正则匹配不到
  function toHalfWidth(str) {
    return str.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    });
  }

  function normalize(str) {
    return toHalfWidth(String(str || ''))
      .replace(/\u3000/g, ' ')
      .replace(/[￥¥]/g, '¥')
      .replace(/[·•・]/g, ' ')
      .replace(/\u00a0|\u200b/g, ' ')
      .replace(/[ \t]{2,}/g, ' ');
  }

  function splitLines(text) {
    return String(text || '')
      .split('\n')
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length > 0; });
  }

  /* ------------------------------------------------------------------ *
   * 三、金额抽取
   * ------------------------------------------------------------------ */

  // 出现这些词的行更可能是"支付金额"
  var AMOUNT_KEYWORD = /(实付|实际支付|实付款|合计|总计|共计|累计|支付金额|付款金额|订单金额|交易金额|消费金额|应收|应付|小计|总额|本次支付|所付金额|金额)/;
  // 出现这些词的行里，数字几乎一定不是金额（单号、卡号、时间、优惠）
  var NOISE_KEYWORD = /(订单号|交易单号|商户单号|流水号|单号|卡号|尾号|账号|户名|积分|余额|优惠|立减|折扣|红包|代金券|券|时间|日期|方式|状态|编号|编码|电话|手机|验证码|笔数|次数|排序|页码)/;

  function collectAmountCandidates(lines) {
    var cands = [];
    var numRe = /([¥])?\s*(-)?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(元)?/g;

    lines.forEach(function (line, idx) {
      var re = new RegExp(numRe.source, 'g');
      var m;
      while ((m = re.exec(line)) !== null) {
        var numStr = m[3].replace(/,/g, '');
        var val = parseFloat(numStr);
        if (!isFinite(val) || val <= 0 || val > 1e6) continue;

        var score = 0;
        if (m[1]) score += 3;                                 // 带 ¥
        if (m[4]) score += 2;                                 // 带"元"
        if (/^\d+\.\d{2}$/.test(numStr)) score += 1;          // 两位小数，像金额
        if (/^\d+\.\d{1}$/.test(numStr)) score -= 1;          // 一位小数不太像
        if (AMOUNT_KEYWORD.test(line)) score += 4;
        if (NOISE_KEYWORD.test(line)) score -= 6;
        if (/^\s*[-+]?\s*¥?\s*\d{1,3}(?:\.\d{1,2})?\s*$/.test(line)) score += 3; // 整行只有一个数字（大字号金额）
        if (line.indexOf(':') >= 0 && /\d{1,2}:\d{2}/.test(line)) score -= 4;    // 时间行
        if (/^\d{4}[-/年.]\d{1,2}/.test(line)) score -= 3;                       // 日期行
        if (!m[1] && !m[4] && /^\d+$/.test(numStr)) score -= 2;                  // 无任何货币标记的纯整数
        if (val > 100000) score -= 2;

        cands.push({ val: val, score: score, line: idx, raw: m[0] });
      }
    });

    cands.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return b.val - a.val;
    });
    return cands;
  }

  function extractAmount(lines) {
    var cands = collectAmountCandidates(lines);
    if (!cands.length) return { amount: null, strong: false };

    var best = cands[0];
    // 分数太低说明大概率是识别噪音（比如订单号被切碎）
    var strong = best.score >= 4;
    if (best.score < 0) return { amount: null, strong: false };
    return { amount: Math.round(best.val * 100) / 100, strong: strong };
  }

  /* ------------------------------------------------------------------ *
   * 四、日期 / 时间抽取
   * ------------------------------------------------------------------ */

  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function toISO(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

  function extractDate(text, now) {
    now = now || new Date();
    var result = { date: null, time: '' };

    // 时间：HH:MM（排除被当成金额的可能性）
    var tm = text.match(/(?<!\d)([01]?\d|2[0-3])\s*:\s*([0-5]\d)(?!\d)/);
    if (tm) result.time = pad2(parseInt(tm[1], 10)) + ':' + tm[2];

    // 1) 完整年月日 2026-10-17 / 2026/10/17 / 2026年10月17日 / 2026.10.17
    var m = text.match(/(20\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?/);
    if (m) {
      var y = parseInt(m[1], 10), mo = parseInt(m[2], 10), da = parseInt(m[3], 10);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        result.date = y + '-' + pad2(mo) + '-' + pad2(da);
        return result;
      }
    }

    // 2) 月日：10月17日 / 10-17 / 10/17（月在前）
    var m2 = text.match(/(?<!\d)(\d{1,2})\s*[月/-]\s*(\d{1,2})\s*日?(?!\d)/);
    if (m2) {
      var mo2 = parseInt(m2[1], 10), da2 = parseInt(m2[2], 10);
      if (mo2 >= 1 && mo2 <= 12 && da2 >= 1 && da2 <= 31) {
        var year = now.getFullYear();
        var guess = new Date(year, mo2 - 1, da2);
        // 跨年：截图是 12 月、当前是 1 月，则算上一年
        if (guess.getTime() - now.getTime() > 1000 * 60 * 60 * 24 * 3) year -= 1;
        result.date = year + '-' + pad2(mo2) + '-' + pad2(da2);
        return result;
      }
    }

    // 3) 相对日期
    if (/前天/.test(text)) {
      result.date = toISO(new Date(now.getTime() - 2 * 86400000));
    } else if (/昨天|昨日/.test(text)) {
      result.date = toISO(new Date(now.getTime() - 86400000));
    } else if (/今天|今日/.test(text)) {
      result.date = toISO(now);
    }

    return result;
  }

  /* ------------------------------------------------------------------ *
   * 五、商户抽取
   * ------------------------------------------------------------------ */

  var MERCHANT_KEY = /(商户全称|商户名称|商户简称|商户|收款方|收款人|收款账户|交易对方|对方账户|对方|商家名称|商家|转账给|付款给|转给|门店名称|店铺名称|收款商户)/;
  // 这些是界面文字，不能当商户名
  var STOP_WORDS = /^(微信支付|支付宝|云闪付|账单|账单详情|交易详情|订单详情|支付成功|付款成功|交易成功|转账成功|充值成功|缴费成功|提现成功|退款成功|收款成功|扣款成功|扣费成功|消费成功|收款到账|到账通知|全部账单|当前状态|支付时间|付款时间|交易时间|创建时间|付款方式|支付方式|交易方式|商品说明|商品名称|订单编号|订单号|交易单号|商户单号|查看更多|查看详情|查看账单|联系商家|联系客服|对此订单有疑问|再次购买|申请开票|电子发票|开发票|请勿泄露|谨防|诈骗|举报|投诉|评价|详情|完成|确定|取消|返回|关闭|我的|首页|服务|消息|发现|通讯录|支付|收款|消费|总计|合计|金额|备注|余额|零钱|银行卡|储蓄卡|信用卡|优惠|立减|满减|全部|其他|提示|注意)$/;
  var LEGAL_SUFFIX = /(有限公司|有限责任公司|股份有限公司|分公司|集团|个体工商户)/;
  // 界面提示类文案，只要出现在行内就不可能是商户名
  var NOISE_MERCHANT = /(请勿泄露|谨防|诈骗|扫码|二维码|联系客服|申请开票|电子发票|该订单|本订单|如有疑问|安全提醒|反诈)/;

  function cleanMerchant(s) {
    return String(s || '')
      .replace(/^[\s:：\-—>》"'“”·]+/, '')
      .replace(/[\s:：\-—<《"'“”]+$/, '')
      .replace(/^\(?\s*merchant\s*\)?/i, '')
      .trim();
  }

  function isBadMerchant(s) {
    if (!s) return true;
    if (s.length < 2 || s.length > 30) return true;
    if (STOP_WORDS.test(s)) return true;
    if (NOISE_MERCHANT.test(s)) return true;
    if (/^[\d\s.,¥¥\-+/]+$/.test(s)) return true;          // 纯数字
    if (/^\d{4}[-/.年]/.test(s)) return true;               // 日期
    if (/\d{1,2}:\d{2}/.test(s)) return true;               // 时间
    if (/[¥]/.test(s)) return true;
    return false;
  }

  function extractMerchant(lines) {
    var cands = [];

    lines.forEach(function (line, idx) {
      // (a) 关键词同行："商户全称 瑞幸咖啡(北京)有限公司" / "付款给：老王便利店"
      var km = line.match(MERCHANT_KEY);
      if (km) {
        var rest = cleanMerchant(line.slice(km.index + km[0].length));
        if (!isBadMerchant(rest)) {
          var s = 3;
          if (LEGAL_SUFFIX.test(rest)) s -= 1;      // 法人全称不如门店名友好
          if (idx <= 5) s += 1;
          cands.push({ name: rest, score: s, line: idx });
        }
        // 关键词独占一行，值在下一行
        if (rest === '' && lines[idx + 1]) {
          var nx = cleanMerchant(lines[idx + 1]);
          if (!isBadMerchant(nx)) {
            var s2 = 3;
            if (LEGAL_SUFFIX.test(nx)) s2 -= 1;
            cands.push({ name: nx, score: s2, line: idx + 1 });
          }
        }
      }

      // (b) 标题型行：以中文/字母为主的短行，位置靠前，常是店铺名
      var t = cleanMerchant(line);
      if (!isBadMerchant(t) && !MERCHANT_KEY.test(t)) {
        var cn = (t.match(/[\u4e00-\u9fa5]/g) || []).length;
        var digits = (t.match(/\d/g) || []).length;
        if (cn >= 2 && cn / t.length >= 0.4 && digits / t.length < 0.4) {
          var sc = 1;
          if (idx <= 2) sc += 2;
          else if (idx <= 5) sc += 1;
          if (t.length >= 3 && t.length <= 14) sc += 1;
          cands.push({ name: t, score: sc, line: idx });
        }
      }
    });

    if (!cands.length) return { merchant: '', strong: false };

    cands.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      return a.line - b.line;   // 同分取更靠前的
    });
    return { merchant: cands[0].name, strong: cands[0].score >= 3 };
  }

  /* ------------------------------------------------------------------ *
   * 六、类别推断
   * ------------------------------------------------------------------ */

  var CATEGORY_RULES = [
    ['transport', ['滴滴', '花小猪', 'T3出行', '曹操出行', '出租车', '打车', '网约车', '地铁', '公交', '巴士', '高铁', '铁路', '12306', '火车票', '机票', '航空', '机场', '加油', '中石化', '中石油', '充电桩', '停车', '高速', 'ETC', '共享单车', '哈啰', '青桔', '摩拜', '顺风车', '出行', '车费']],
    ['food', ['餐饮', '美食', '外卖', '美团', '饿了么', '肯德基', 'KFC', '麦当劳', '德克士', '星巴克', '瑞幸', '库迪', '咖啡', '奶茶', '喜茶', '奈雪', '古茗', '茶百道', '蜜雪', '海底捞', '火锅', '烧烤', '拉面', '面馆', '米线', '快餐', '餐厅', '饭店', '食堂', '早餐', '午餐', '晚餐', '小吃', '烘焙', '面包', '蛋糕', '料理', '寿司', '汉堡']],
    ['shopping', ['淘宝', '天猫', '京东', '拼多多', '唯品会', '抖音商城', '小红书', '商城', '旗舰店', '专卖店', '优衣库', '无印良品', '服饰', '鞋', '箱包', '数码', '手机', '电脑', '苏宁', '国美', '奥特莱斯', '百货', '商场']],
    ['daily', ['超市', '便利店', '7-11', '全家', '罗森', '便利蜂', '沃尔玛', '家乐福', '永辉', '盒马', '华润万家', '大润发', '山姆', '洗护', '日用', '纸巾', '屈臣氏', '名创优品', '菜市场', '生鲜', '水果', '五金', '洗衣', '理发', '美发']],
    ['fun', ['电影', '影城', '影院', '猫眼', '淘票票', '游戏', 'steam', '腾讯视频', '爱奇艺', '优酷', '哔哩哔哩', 'B站', '网易云音乐', 'QQ音乐', 'KTV', '剧本杀', '密室', '门票', '景区', '旅游', '酒店', '民宿', '携程', '飞猪', '去哪儿', '同程', '健身', '游泳', '球馆', '网吧', '演出', '音乐会']],
    ['medical', ['医院', '药房', '药店', '大药房', '诊所', '门诊', '挂号', '体检', '口腔', '牙科', '眼科', '医保', '医疗', '卫生院', '保健', '药品']],
    ['home', ['房租', '租金', '房东', '物业', '水费', '电费', '燃气', '天然气', '暖气', '取暖', '家具', '宜家', '装修', '建材', '家电', '维修', '保洁', '搬家', '公寓']],
    ['comm', ['话费', '流量', '中国移动', '中国联通', '中国电信', '宽带', '手机费', '通讯']],
    ['study', ['学费', '书店', '当当', '得到', '课程', '培训', '教育', '网课', '文具', '考试', '报名费', '知识付费', '图书']],
    ['gift', ['红包', '礼金', '随礼', '份子', '人情', '礼物', '捐赠', '礼品']]
  ];

  // 长关键词优先（"美团单车" 要先于 "美团" 命中）
  var FLAT_RULES = (function () {
    var arr = [];
    CATEGORY_RULES.forEach(function (rule) {
      rule[1].forEach(function (kw) { arr.push({ kw: kw.toLowerCase(), cat: rule[0] }); });
    });
    arr.sort(function (a, b) { return b.kw.length - a.kw.length; });
    return arr;
  })();

  function guessCategory(text) {
    var hay = String(text || '').toLowerCase();
    for (var i = 0; i < FLAT_RULES.length; i++) {
      if (hay.indexOf(FLAT_RULES[i].kw) >= 0) {
        return { category: FLAT_RULES[i].cat, hit: FLAT_RULES[i].kw, matched: true };
      }
    }
    return { category: 'other', hit: '', matched: false };
  }

  /* ------------------------------------------------------------------ *
   * 七、总入口
   * ------------------------------------------------------------------ */

  /**
   * 从 OCR 文本中抽取账单信息
   * @param {string} rawText
   * @param {{now?:Date}} [opts]
   * @returns {{fields:{amount,merchant,date,time,category}, warnings:Array, confidence:number, lines:Array}}
   */
  function extractBill(rawText, opts) {
    opts = opts || {};
    var now = opts.now || new Date();
    var text = normalize(rawText);
    var lines = splitLines(text);

    var warnings = [];
    var today = toISO(now);

    var amountInfo = extractAmount(lines);
    var dateInfo = extractDate(text, now);
    var merchantInfo = extractMerchant(lines);

    // 类别判断：优先看商户名（更准），商户没线索再看全文
    var catInfo = guessCategory(merchantInfo.merchant || '');
    if (!catInfo.matched) catInfo = guessCategory(text);

    var fields = {
      amount: amountInfo.amount,
      merchant: merchantInfo.merchant || '',
      date: dateInfo.date || today,
      time: dateInfo.time || '',
      category: catInfo.category
    };

    if (fields.amount === null) warnings.push('未识别到金额，请手动填写');
    else if (!amountInfo.strong) warnings.push('金额置信度较低，请核对');
    if (!fields.merchant) warnings.push('未识别到商户，请手动填写');
    if (!dateInfo.date) warnings.push('未识别到消费日期');
    if (!catInfo.matched) warnings.push('未能判断类别，已默认「其他」');

    var score = 0;
    if (fields.amount !== null) score += amountInfo.strong ? 0.5 : 0.32;
    if (merchantInfo.merchant) score += merchantInfo.strong ? 0.25 : 0.14;
    if (dateInfo.date) score += 0.15;
    if (catInfo.matched) score += 0.15;
    score = Math.min(0.97, score);
    if (!fields.amount) score = Math.min(score, 0.35);

    return {
      fields: fields,
      warnings: warnings,
      confidence: Math.round(score * 100) / 100,
      lines: lines,
      text: text
    };
  }

  global.ReceiptOCR = {
    recognize: recognize,
    ensureEngine: ensureEngine,
    warmup: warmup,
    reset: reset,
    onStatus: onStatus,
    getStatus: getStatus,
    isReady: isReady,
    getState: getState,
    extractBill: extractBill,
    // 以下导出便于单元测试
    _internal: {
      normalize: normalize,
      extractAmount: extractAmount,
      extractDate: extractDate,
      extractMerchant: extractMerchant,
      guessCategory: guessCategory,
      toISO: toISO
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
