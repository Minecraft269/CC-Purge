import fs from "node:fs";
import path from "node:path";
import { VERSION } from "./constants.mjs";
import { createRelayServer, defaultRelayConfigPath, loadRelayConfig, normalizeRelayConfig, relayHealth, saveRelayConfig, RelayConfigError } from "./relay.mjs";

const HELP = `cc-purge relay ${VERSION} — opt-in local loopback relay for provider switchers

  cc-purge relay init --upstream <URL> [--route <name>] [--port 15731]
                      [--append-system-file <file>] [--config <file>] [--force]
      生成 relay 配置，并输出要填进 CCSwitch 等供应商管理器的 Base URL。
      不修改 settings.json、CCSwitch 数据库或任何真实 provider 密钥。
  cc-purge relay status [--config <file>]
      校验配置并探测本机 relay /__cc_purge/health。
  cc-purge relay serve [--config <file>]
      前台运行，仅监听 127.0.0.1；Ctrl+C 停止。透明转发流式响应，不记录请求体/认证头。
  cc-purge relay help

URL 拓扑：Claude -> CCSwitch -> 本 relay -> 真实 provider。
在 CCSwitch UI 将该 provider 的 Base URL 指向 init 输出的 /r/<route> URL。
请求改写仅支持 Anthropic 格式的可选 system 末尾追加；第一版不改写流式响应、不内置早停重试。`;

function take(args, name) {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith("--")) throw new RelayConfigError(`${name} requires a value`);
  args.splice(i, 2);
  return value;
}

const out = (text) => process.stdout.write(`${text}\n`);

export async function runRelayCli(args, { json = false, env = process.env, homeDir } = {}) {
  const sub = args.shift() || "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    out(HELP);
    return 0;
  }
  if (sub === "init") {
    const upstream = take(args, "--upstream");
    const routeName = take(args, "--route") || "default";
    const portText = take(args, "--port") || "15731";
    const format = take(args, "--format") || "anthropic";
    const appendFile = take(args, "--append-system-file");
    const explicitConfig = take(args, "--config");
    const force = args.includes("--force");
    if (force) args.splice(args.indexOf("--force"), 1);
    if (args.length) throw new RelayConfigError(`unknown relay init options: ${args.join(" ")}`);
    if (!upstream) throw new RelayConfigError("relay init requires --upstream <real provider Base URL>");
    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RelayConfigError("--port must be an integer 1..65535");
    const configPath = explicitConfig ? path.resolve(explicitConfig) : defaultRelayConfigPath({ env, homeDir });
    if (fs.existsSync(configPath) && !force) throw new RelayConfigError(`relay config already exists: ${configPath}; pass --force to replace it`);
    let rewrite;
    if (appendFile) {
      const text = fs.readFileSync(path.resolve(appendFile), "utf8");
      rewrite = { appendSystemText: text };
    }
    const config = normalizeRelayConfig({ schemaVersion: 1, listen: { host: "127.0.0.1", port }, routes: { [routeName]: { upstream, format, ...(rewrite ? { rewrite } : {}) } } });
    saveRelayConfig(configPath, config);
    const providerBaseUrl = `http://${config.listen.host}:${port}/r/${routeName}`;
    const report = { ok: true, configPath, providerBaseUrl, port, route: routeName, upstream: config.routes[routeName].upstream, rewrite: Boolean(rewrite), note: "Do not edit settings.json or CCSwitch DB. Enter providerBaseUrl as this provider's Base URL in CCSwitch UI; keep the real token there." };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(`Relay 配置已写入：${configPath}`);
      out(`1) 前台启动：node <cc-purge.mjs> relay serve`);
      out(`2) 在 CCSwitch UI 编辑/复制需要拦截的供应商，把 Base URL 改为：${providerBaseUrl}`);
      out(`   API 格式：${format}；真实 Token 保持在 CCSwitch 中，relay 不读取或写 CCSwitch DB/settings.json。`);
      if (rewrite) out("   已启用请求改写：向 Anthropic system 末尾追加指定文件文本。");
      else out("   当前为透明转发（可后续 --force --append-system-file 启用请求追加）。");
    }
    return 0;
  }
  let effectiveConfig;
  const configFlag = args.indexOf("--config");
  if (configFlag >= 0) {
    const value = args[configFlag + 1];
    if (!value || value.startsWith("--")) throw new RelayConfigError("--config requires a value");
    effectiveConfig = path.resolve(value);
    args.splice(configFlag, 2);
  }
  if (!effectiveConfig) effectiveConfig = defaultRelayConfigPath({ env, homeDir });
  if (args.length) throw new RelayConfigError(`unknown relay options: ${args.join(" ")}`);
  if (sub === "status") {
    const config = loadRelayConfig(effectiveConfig);
    const health = await relayHealth(config);
    const report = { ok: true, configured: true, running: health.running, configPath: effectiveConfig, listen: config.listen, routes: Object.keys(config.routes), providerBaseUrls: Object.keys(config.routes).map((name) => `http://${config.listen.host}:${config.listen.port}/r/${name}`) };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      out(`Relay 配置：${effectiveConfig}`);
      out(`运行中：${report.running ? "是" : "否"} · 监听 ${config.listen.host}:${config.listen.port}`);
      for (const url of report.providerBaseUrls) out(`  CCSwitch Base URL: ${url}`);
    }
    return report.running ? 0 : 1;
  }
  if (sub === "serve") {
    const config = loadRelayConfig(effectiveConfig);
    const logger = process.env.CC_PURGE_RELAY_LOG === "1" ? (line) => process.stderr.write(`[cc-purge-relay] ${line}\n`) : () => {};
    const server = createRelayServer(config, { logger });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(config.listen.port, config.listen.host, resolve); });
    const actualPort = server.address().port;
    out(`CC-Purge relay listening on http://${config.listen.host}:${actualPort} (config ${effectiveConfig})`);
    for (const name of Object.keys(config.routes)) out(`  CCSwitch Base URL: http://${config.listen.host}:${actualPort}/r/${name}`);
    await new Promise((resolve) => {
      const stop = () => { server.close(() => resolve()); setTimeout(() => process.exit(0), 1000).unref(); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }
  throw new RelayConfigError(`unknown relay subcommand: ${sub}`);
}
