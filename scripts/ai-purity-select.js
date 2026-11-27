/**
 * Quantumult X AI 节点纯净度自动优选脚本（支持 BoxJS 可视化配置与单节点点检）
 *
 * 工作流：
 *   1. 读取 BoxJS 参数（未安装 BoxJS 时使用内置默认值）
 *   2. 先测主池（纯净家宽）：延迟测活 -> 逐节点探测出口 IP 纯净度与真实国家码 -> 排除受限地区
 *   3. 选出纯净度最高（±5 分内取最低延迟）且达到及格线的家宽节点
 *   4. 若家宽全挂、全在受限地区或均不达标，自动降级检测备选池（普通机场非港俄节点）
 *   5. 通过 set_policy_state 自动切换目标 static 策略组，并将榜单写入 BoxJS 面板
 *
 * 运行模式：
 *   - [task_local] 定时任务 / 手动点击运行：执行完整优选并自动切组
 *   - [task_local] event-interaction：在 QX 节点详情里点击，单节点检测纯净度并弹窗展示
 */

const KEYS = {
  targetPolicy: "ai_purity_target_policy",
  primaryPool: "ai_purity_primary_pool",
  fallbackPool: "ai_purity_fallback_pool",
  blockedCountries: "ai_purity_blocked_countries",
  minScore: "ai_purity_min_score",
  primaryLimit: "ai_purity_primary_limit",
  fallbackLimit: "ai_purity_fallback_limit",
  ipapiKey: "ai_purity_ipapi_key",
  notifyMode: "ai_purity_notify_mode",
  lastNode: "ai_purity_last_node",
  lastSource: "ai_purity_last_source",
  lastSummary: "ai_purity_last_summary",
  lastReport: "ai_purity_last_report",
};

const DEFAULTS = {
  targetPolicy: "🧪 AI 纯净优选",
  primaryPool: "🏡 家宽-全部节点",
  fallbackPool: "✈️ 机场-AI备选",
  blockedCountries: "HK,MO,CN,RU,BY,KP,IR,SY,CU",
  minScore: 60,
  primaryLimit: 10,
  fallbackLimit: 6,
  ipapiKey: "",
  notifyMode: "change", // change | always | silent
};

const SCORE_TIE_TOLERANCE = 5;
const PROBE_TIMEOUT_MS = 6500;
const PROBE_CONCURRENCY = 2;

const BUILTIN_POLICIES = new Set(["direct", "reject", "proxy"]);
const INFO_NODE_RE = /(剩余|流量|过期|到期|官网|重置|套餐|地址|网址|群组|频道|通知|更新|维护)/i;
const CLOUD_KEYWORDS_RE =
  /\b(amazon|aws|google\s*cloud|microsoft|azure|digitalocean|vultr|linode|akamai|oracle|ovh|hetzner|alibaba|aliyun|tencent|cloudflare|leaseweb|datacamp|m247|cogent|choopa|contabo|scaleway|upcloud|kamatera|racknerd|cloudcone|bandwagon|it7|zenlayer|xtom)\b/i;

function readPref(key, fallback) {
  try {
    if (typeof $prefs !== "undefined" && $prefs && typeof $prefs.valueForKey === "function") {
      const val = $prefs.valueForKey(key);
      if (val !== undefined && val !== null && String(val).trim() !== "") {
        return String(val).trim();
      }
    }
  } catch (e) {}
  return fallback;
}

function writePref(key, value) {
  try {
    if (typeof $prefs !== "undefined" && $prefs && typeof $prefs.setValueForKey === "function") {
      $prefs.setValueForKey(String(value === undefined || value === null ? "" : value), key);
    }
  } catch (e) {}
}

function loadConfig() {
  const blockedRaw = readPref(KEYS.blockedCountries, DEFAULTS.blockedCountries);
  const blockedSet = new Set(
    blockedRaw
      .split(/[,，\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)
  );

  const toInt = (raw, def, min, max) => {
    const n = parseInt(raw, 10);
    if (Number.isNaN(n)) return def;
    return Math.min(max, Math.max(min, n));
  };

  const notifyRaw = readPref(KEYS.notifyMode, DEFAULTS.notifyMode).toLowerCase();
  const notifyMode = ["change", "always", "silent"].includes(notifyRaw)
    ? notifyRaw
    : DEFAULTS.notifyMode;

  return {
    targetPolicy: readPref(KEYS.targetPolicy, DEFAULTS.targetPolicy),
    primaryPool: readPref(KEYS.primaryPool, DEFAULTS.primaryPool),
    fallbackPool: readPref(KEYS.fallbackPool, DEFAULTS.fallbackPool),
    blockedSet,
    minScore: toInt(readPref(KEYS.minScore, String(DEFAULTS.minScore)), DEFAULTS.minScore, 0, 100),
    primaryLimit: toInt(
      readPref(KEYS.primaryLimit, String(DEFAULTS.primaryLimit)),
      DEFAULTS.primaryLimit,
      1,
      30
    ),
    fallbackLimit: toInt(
      readPref(KEYS.fallbackLimit, String(DEFAULTS.fallbackLimit)),
      DEFAULTS.fallbackLimit,
      1,
      20
    ),
    ipapiKey: readPref(KEYS.ipapiKey, DEFAULTS.ipapiKey),
    notifyMode,
  };
}

function sendConfigMessage(message) {
  return $configuration.sendMessage(message).then((res) => {
    if (res && res.error) {
      throw new Error(`${message.action} failed: ${res.error}`);
    }
    return (res && res.ret) || {};
  });
}

function extractCandidates(policyMap, policyName) {
  if (!policyMap || !policyName) return [];
  const entry = policyMap[policyName];
  if (!entry) return [];

  let list = [];
  if (Array.isArray(entry)) {
    list = entry;
  } else if (Array.isArray(entry.candidates)) {
    list = entry.candidates;
  } else if (Array.isArray(entry.servers)) {
    list = entry.servers;
  }

  return list.filter(
    (name) =>
      typeof name === "string" &&
      name.trim() !== "" &&
      !BUILTIN_POLICIES.has(name.toLowerCase()) &&
      !INFO_NODE_RE.test(name)
  );
}

function fetchWithTimeout(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`timeout after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    $task.fetch(request).then(
      (resp) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(resp);
        }
      },
      (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      }
    );
  });
}

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(n)));
}

function parseAbuseTierPenalty(scoreStr) {
  if (!scoreStr || typeof scoreStr !== "string") return 0;
  const s = scoreStr.toLowerCase();
  if (s.includes("very high")) return 25;
  if (s.includes("high")) return 18;
  if (s.includes("elevated")) return 10;
  if (s.includes("low") && !s.includes("very low")) return 3;
  return 0;
}

function scoreIpApiIs(data, blockedSet) {
  const countryCode = String((data.location && data.location.country_code) || "").toUpperCase();
  const country = (data.location && data.location.country) || countryCode || "未知";
  const city = (data.location && data.location.city) || "";
  const org = (data.company && data.company.name) || (data.asn && data.asn.org) || "未知ISP";
  const companyType = String((data.company && data.company.type) || "").toLowerCase();
  const asnType = String((data.asn && data.asn.type) || "").toLowerCase();
  const ip = data.ip || "未知";

  if (data.is_bogon) {
    return {
      provider: "ipapi.is",
      ip,
      countryCode,
      country,
      city,
      org,
      typeLabel: "保留IP",
      score: 0,
      blocked: true,
      reasons: ["bogon"],
    };
  }

  if (!countryCode || blockedSet.has(countryCode)) {
    return {
      provider: "ipapi.is",
      ip,
      countryCode: countryCode || "??",
      country,
      city,
      org,
      typeLabel: "受限地区",
      score: 0,
      blocked: true,
      reasons: [`受限地区(${countryCode || "未知"})`],
    };
  }

  let score = 100;
  const reasons = [];

  if (data.is_tor) {
    score -= 60;
    reasons.push("Tor");
  }
  if (data.is_proxy) {
    score -= 45;
    reasons.push("代理");
  }
  if (data.is_vpn) {
    score -= 35;
    reasons.push("VPN");
  }
  if (data.is_abuser) {
    score -= 35;
    reasons.push("滥用记录");
  }
  if (data.is_datacenter) {
    score -= 30;
    reasons.push("机房");
  }

  const companyPenalty = parseAbuseTierPenalty(data.company && data.company.abuser_score);
  const asnPenalty = parseAbuseTierPenalty(data.asn && data.asn.abuser_score);
  const abusePenalty = Math.max(companyPenalty, asnPenalty);
  if (abusePenalty > 0) {
    score -= abusePenalty;
    reasons.push(`风险-${abusePenalty}`);
  }

  let typeLabel = "商宽/普通";
  if (!data.is_datacenter && (companyType === "isp" || asnType === "isp")) {
    typeLabel = "原生家宽ISP";
  } else if (data.is_datacenter || companyType === "hosting" || asnType === "hosting") {
    typeLabel = "机房IP";
  } else if (companyType === "business" || asnType === "business") {
    typeLabel = "商宽IP";
  }

  return {
    provider: "ipapi.is",
    ip,
    countryCode,
    country,
    city,
    org,
    typeLabel,
    score: clampScore(score),
    blocked: false,
    reasons,
  };
}

function scoreIpApi(data, blockedSet) {
  if (!data || data.status !== "success") {
    throw new Error(`ip-api failed: ${(data && data.message) || "invalid payload"}`);
  }

  const countryCode = String(data.countryCode || "").toUpperCase();
  const country = data.country || countryCode || "未知";
  const city = data.city || "";
  const org = data.isp || data.org || data.as || "未知ISP";
  const ip = data.query || "未知";

  if (!countryCode || blockedSet.has(countryCode)) {
    return {
      provider: "ip-api",
      ip,
      countryCode: countryCode || "??",
      country,
      city,
      org,
      typeLabel: "受限地区",
      score: 0,
      blocked: true,
      reasons: [`受限地区(${countryCode || "未知"})`],
    };
  }

  let score = 100;
  const reasons = [];
  const hosting = Boolean(data.hosting);
  const proxy = Boolean(data.proxy);
  const mobile = Boolean(data.mobile);

  if (proxy) {
    score -= 45;
    reasons.push("代理/VPN");
  }
  if (hosting) {
    score -= 35;
    reasons.push("机房");
  } else {
    const meta = `${data.isp || ""} ${data.org || ""} ${data.as || ""}`;
    if (CLOUD_KEYWORDS_RE.test(meta)) {
      score -= 15;
      reasons.push("云厂商段");
    }
  }

  let typeLabel = "原生家宽ISP";
  if (proxy) {
    typeLabel = "代理IP";
  } else if (hosting) {
    typeLabel = "机房IP";
  } else if (mobile) {
    typeLabel = "移动原生IP";
  } else if (reasons.includes("云厂商段")) {
    typeLabel = "疑似机房";
  }

  return {
    provider: "ip-api",
    ip,
    countryCode,
    country,
    city,
    org,
    typeLabel,
    score: clampScore(score),
    blocked: false,
    reasons,
  };
}

async function probeNodePurity(nodeName, config) {
  if (config.ipapiKey) {
    try {
      const resp = await fetchWithTimeout(
        {
          url: `https://api.ipapi.is/?key=${encodeURIComponent(config.ipapiKey)}`,
          opts: { policy: nodeName },
        },
        PROBE_TIMEOUT_MS
      );
      const status = resp.statusCode || resp.status || 200;
      if (status === 200 && resp.body) {
        const parsed = JSON.parse(resp.body);
        if (parsed && parsed.ip && typeof parsed.is_datacenter === "boolean") {
          return scoreIpApiIs(parsed, config.blockedSet);
        }
      }
      console.log(`[AI纯净优选] ipapi.is 异常(HTTP ${status})，节点 ${nodeName} 回退 ip-api.com`);
    } catch (e) {
      console.log(`[AI纯净优选] ipapi.is 请求失败(${e.message || e})，回退 ip-api.com`);
    }
  }

  const resp = await fetchWithTimeout(
    {
      url: "http://ip-api.com/json/?fields=status,message,countryCode,country,city,isp,org,as,mobile,proxy,hosting,query&lang=zh-CN",
      opts: { policy: nodeName },
    },
    PROBE_TIMEOUT_MS
  );
  const status = resp.statusCode || resp.status || 200;
  if (status !== 200 || !resp.body) {
    throw new Error(`ip-api HTTP ${status}`);
  }
  const parsed = JSON.parse(resp.body);
  return scoreIpApi(parsed, config.blockedSet);
}

async function benchmarkNodes(nodes) {
  if (!nodes.length) return [];
  const ret = await sendConfigMessage({
    action: "url_latency_benchmark",
    content: nodes,
  });

  const alive = [];
  for (const name of nodes) {
    const entry = ret[name];
    let latency = -1;
    if (Array.isArray(entry)) {
      latency = typeof entry[1] === "number" ? entry[1] : entry[0];
    } else if (typeof entry === "number") {
      latency = entry;
    }
    if (latency > 0) {
      alive.push({ name, latency });
    }
  }
  alive.sort((a, b) => a.latency - b.latency);
  return alive;
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const workers = [];
  const count = Math.min(concurrency, items.length);
  for (let i = 0; i < count; i++) {
    workers.push(next());
  }
  await Promise.all(workers);
  return results;
}

async function evaluatePool(poolName, nodes, limit, config) {
  if (!nodes.length) {
    return { aliveCount: 0, results: [] };
  }

  const alive = await benchmarkNodes(nodes);
  if (!alive.length) {
    return { aliveCount: 0, results: [] };
  }

  const targets = alive.slice(0, limit);
  const probed = await mapWithConcurrency(targets, PROBE_CONCURRENCY, async (item) => {
    try {
      const info = await probeNodePurity(item.name, config);
      return {
        pool: poolName,
        name: item.name,
        latency: item.latency,
        ok: true,
        ...info,
      };
    } catch (e) {
      return {
        pool: poolName,
        name: item.name,
        latency: item.latency,
        ok: false,
        blocked: false,
        score: -1,
        error: String((e && e.message) || e),
      };
    }
  });

  return { aliveCount: alive.length, results: probed };
}

function pickBestNode(results, minScore, requireMinScore) {
  const valid = results.filter((r) => r && r.ok && !r.blocked);
  if (!valid.length) return null;

  const eligible = requireMinScore ? valid.filter((r) => r.score >= minScore) : valid;
  if (!eligible.length) return null;

  const bestScore = Math.max(...eligible.map((r) => r.score));
  const topTier = eligible.filter((r) => r.score >= bestScore - SCORE_TIE_TOLERANCE);
  topTier.sort((a, b) => a.latency - b.latency || b.score - a.score);
  return topTier[0];
}

function formatNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function buildReportLines(primaryRes, fallbackRes, chosen, sourceLabel) {
  const lines = [];
  lines.push(`[${formatNow()}] 选中(${sourceLabel}): ${chosen.name}`);
  lines.push(
    `出口: ${chosen.ip} | ${chosen.countryCode} ${chosen.city || chosen.country} | ${chosen.typeLabel} | ${chosen.score}分 | ${chosen.latency}ms`
  );
  lines.push(`运营商: ${chosen.org}`);

  const appendPool = (title, list) => {
    if (!list.length) return;
    lines.push(`--- ${title} ---`);
    const sorted = [...list].sort((a, b) => b.score - a.score || a.latency - b.latency);
    for (const r of sorted) {
      if (!r.ok) {
        lines.push(`✗ ${r.name} | ${r.latency}ms | 探测失败(${r.error})`);
      } else if (r.blocked) {
        lines.push(`⊘ ${r.name} | ${r.countryCode} | ${r.latency}ms | ${r.reasons.join(",")}`);
      } else {
        const mark = r.name === chosen.name ? "★" : "•";
        const extra = r.reasons.length ? ` (${r.reasons.join(",")})` : "";
        lines.push(
          `${mark} ${r.name} | ${r.score}分 | ${r.typeLabel} | ${r.countryCode} | ${r.latency}ms${extra}`
        );
      }
    }
  };

  appendPool("纯净家宽池", primaryRes);
  appendPool("机场备选池", fallbackRes);
  return lines.join("\n");
}

async function runSingleNodeCheck(nodeName) {
  const config = loadConfig();
  try {
    const alive = await benchmarkNodes([nodeName]);
    const latencyStr = alive.length ? `${alive[0].latency}ms` : "测速超时";
    const info = await probeNodePurity(nodeName, config);
    const statusText = info.blocked
      ? `❌ 不可用于 AI (${info.reasons.join(" / ")})`
      : info.score >= config.minScore
      ? `✅ 适合 AI (${info.score}分 / ${info.typeLabel})`
      : `⚠️ 纯净度偏低 (${info.score}分 / ${info.typeLabel})`;

    const msg = [
      `节点: ${nodeName}`,
      `结论: ${statusText}`,
      `延迟: ${latencyStr}`,
      `出口 IP: ${info.ip}`,
      `地区: ${info.countryCode} · ${info.country}${info.city ? " " + info.city : ""}`,
      `运营商: ${info.org}`,
      `数据源: ${info.provider}${info.reasons.length ? " | 扣分项: " + info.reasons.join(", ") : ""}`,
    ].join("\n");

    $done({ title: "🧪 AI 节点纯净度检测", message: msg });
  } catch (e) {
    $done({
      title: "🧪 AI 节点纯净度检测",
      message: `节点 ${nodeName} 检测失败：${(e && e.message) || e}`,
    });
  }
}

async function runAutoSelect() {
  const config = loadConfig();
  const prevNode = readPref(KEYS.lastNode, "");
  const prevSource = readPref(KEYS.lastSource, "");

  const policies = await sendConfigMessage({
    action: "get_customized_policy",
    content: [config.targetPolicy, config.primaryPool, config.fallbackPool],
  });

  const targetCandidates = extractCandidates(policies, config.targetPolicy);
  const targetSet = targetCandidates.length ? new Set(targetCandidates) : null;

  const filterAssignable = (list) => (targetSet ? list.filter((n) => targetSet.has(n)) : list);
  const primaryNodes = filterAssignable(extractCandidates(policies, config.primaryPool));
  const fallbackNodes = filterAssignable(extractCandidates(policies, config.fallbackPool));

  console.log(
    `[AI纯净优选] 主池(${config.primaryPool})=${primaryNodes.length}个, 备选池(${config.fallbackPool})=${fallbackNodes.length}个`
  );

  const primaryEval = await evaluatePool("纯净家宽", primaryNodes, config.primaryLimit, config);
  let chosen = pickBestNode(primaryEval.results, config.minScore, true);
  let sourceLabel = "纯净家宽";
  let fallbackEval = { aliveCount: 0, results: [] };

  if (!chosen) {
    console.log("[AI纯净优选] 纯净家宽无达标节点，自动降级检测普通机场备选池...");
    fallbackEval = await evaluatePool("机场备选", fallbackNodes, config.fallbackLimit, config);
    chosen = pickBestNode(fallbackEval.results, config.minScore, true);
    if (chosen) {
      sourceLabel = "机场降级";
    } else {
      // Both pools failed strict minScore; pick the cleanest non-blocked alive node (primary first, then fallback)
      chosen =
        pickBestNode(primaryEval.results, 0, false) ||
        pickBestNode(fallbackEval.results, 0, false);
      if (chosen) {
        sourceLabel = chosen.pool === "纯净家宽" ? "家宽兜底" : "机场兜底";
      }
    }
  }

  if (!chosen) {
    const errMsg = `[${formatNow()}] 家宽与机场备选池均无可用非受限 AI 节点，保持原策略不变`;
    writePref(KEYS.lastSummary, errMsg);
    writePref(
      KEYS.lastReport,
      `${errMsg}\n主池存活: ${primaryEval.aliveCount}/${primaryNodes.length}\n备选池存活: ${fallbackEval.aliveCount}/${fallbackNodes.length}`
    );
    if (config.notifyMode !== "silent") {
      $notify("🧪 AI 纯净优选警告", "未找到可用非受限节点", errMsg);
    }
    console.log(`[AI纯净优选] ${errMsg}`);
    return { switched: false, chosen: null, sourceLabel: "无可用" };
  }

  await sendConfigMessage({
    action: "set_policy_state",
    content: { [config.targetPolicy]: chosen.name },
  });

  const summary = `[${formatNow()}] ${sourceLabel} | ${chosen.name} | ${chosen.score}分(${chosen.typeLabel}) | ${chosen.countryCode} | ${chosen.latency}ms`;
  const report = buildReportLines(primaryEval.results, fallbackEval.results, chosen, sourceLabel);

  writePref(KEYS.lastNode, chosen.name);
  writePref(KEYS.lastSource, sourceLabel);
  writePref(KEYS.lastSummary, summary);
  writePref(KEYS.lastReport, report);

  const changed = chosen.name !== prevNode || sourceLabel !== prevSource;
  const degraded = sourceLabel.includes("降级") || sourceLabel.includes("兜底");
  const shouldNotify =
    config.notifyMode === "always" || (config.notifyMode === "change" && (changed || degraded));

  if (shouldNotify) {
    const subtitle = `${sourceLabel} · ${chosen.score}分 · ${chosen.typeLabel} · ${chosen.countryCode} · ${chosen.latency}ms`;
    const body = `已切换「${config.targetPolicy}」→ ${chosen.name}\n出口: ${chosen.ip} (${chosen.org})`;
    $notify("🧪 AI 纯净优选", subtitle, body);
  }

  console.log(`[AI纯净优选] ${summary}`);
  return { switched: true, chosen, sourceLabel, changed, summary, report };
}

async function main() {
  try {
    if (
      typeof $environment !== "undefined" &&
      $environment &&
      typeof $environment.params === "string" &&
      $environment.params.trim() !== ""
    ) {
      await runSingleNodeCheck($environment.params.trim());
      return;
    }
    await runAutoSelect();
    $done();
  } catch (e) {
    const msg = String((e && e.message) || e);
    console.log(`[AI纯净优选] 运行异常: ${msg}`);
    if (typeof $notify === "function") {
      $notify("🧪 AI 纯净优选异常", "执行失败", msg);
    }
    $done();
  }
}

if (typeof $task !== "undefined" && typeof $configuration !== "undefined") {
  main();
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    KEYS,
    DEFAULTS,
    loadConfig,
    extractCandidates,
    scoreIpApi,
    scoreIpApiIs,
    pickBestNode,
    runAutoSelect,
    runSingleNodeCheck,
    main,
  };
}
