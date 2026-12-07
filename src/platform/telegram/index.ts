/**
 * Telegram entry point:  npm start   (or npm run dev for watch mode)
 * Needs TELEGRAM_BOT_TOKEN. In BotFather, disable privacy mode (/setprivacy -> Disable) or make
 * the bot a group admin, otherwise Telegram only delivers commands, not ordinary messages.
 * The "/" command menu is registered automatically at startup.
 */
import { Bot } from "grammy";
import { autoRetry } from "@grammyjs/auto-retry";
import { loadConfig } from "../../config";
import { openDb } from "../../db/client";
import { Store } from "../../store/store";
import { createLLM } from "../../llm/factory";
import { Logger } from "../../log";
import { systemClock } from "../../clock";
import { LetsMeetEngine } from "../../core/engine/engine";
import { GROUP_COMMANDS, TelegramPlatform, wireTelegram } from "./adapter";

async function main() {
  const cfg = loadConfig();
  const log = new Logger(cfg.LOG_LEVEL);
  if (!cfg.TELEGRAM_BOT_TOKEN) {
    log.error("config.missing_token", { reason: "Set TELEGRAM_BOT_TOKEN (from @BotFather) in .env" });
    process.exit(1);
  }
  const { db, close } = openDb(cfg.DATABASE_PATH);
  const store = new Store(db);
  const llm = createLLM(cfg);
  log.info("llm.ready", { provider: llm.name, model: llm.model });
  if (llm.name === "heuristic") {
    log.warn("llm.offline", { reason: "No GEMINI_API_KEY: using the offline extractor, which understands less" });
  }

  const bot = new Bot(cfg.TELEGRAM_BOT_TOKEN);
  bot.api.config.use(autoRetry());
  const platform = new TelegramPlatform(bot, log);
  const engine = new LetsMeetEngine({
    store,
    platform,
    llm: () => llm,
    clock: systemClock,
    log,
    defaultTz: cfg.DEFAULT_TZ,
    confirmBeforeLock: cfg.CONFIRM_BEFORE_LOCK,
    listenMode: cfg.LISTEN_MODE,
  });
  log.info("engine.ready", { status: cfg.LISTEN_MODE });
  wireTelegram(bot, engine, log, cfg.LISTEN_MODE === "session");
  const commands = cfg.LISTEN_MODE === "session" ? GROUP_COMMANDS : GROUP_COMMANDS.filter((c) => c.command !== "listen");
  await bot.api
    .setMyCommands(commands, { scope: { type: "all_group_chats" } })
    .catch((err) => log.warn("telegram.set_commands_failed", { errorName: err instanceof Error ? err.constructor.name : "Error" }));

  const timer = setInterval(() => void engine.tick(), 5_000);
  const stop = async () => {
    clearInterval(timer);
    await bot.stop();
    close();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  await bot.start({
    allowed_updates: ["message", "callback_query", "my_chat_member"],
    onStart: (me) => {
      log.info("telegram.started", { url: `https://t.me/${me.username}` });
      if (!me.can_read_all_group_messages) {
        log.warn("telegram.privacy_mode_on", {
          reason: "Bot only sees /commands unless it is a group admin. Fix: BotFather /setprivacy",
        });
      }
    },
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
