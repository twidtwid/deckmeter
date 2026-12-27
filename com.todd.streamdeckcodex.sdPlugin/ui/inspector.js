(() => {
  let socket;
  let context;
  let actionId = "";
  let settings = {};

  const app = document.getElementById("app");

  window.connectElgatoStreamDeckSocket = (
    port,
    uuid,
    registerEvent,
    _info,
    actionInfo,
  ) => {
    context = uuid;
    const info = JSON.parse(actionInfo);
    actionId = info.action;
    settings = info.payload?.settings || {};
    socket = new WebSocket(`ws://127.0.0.1:${port}`);
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({ event: registerEvent, uuid }));
      render();
    });
  };

  function select(name, label, values, fallback) {
    const current = settings[name] || fallback;
    return `<label>${label}<select data-setting="${name}">${values
      .map(
        ([value, title]) =>
          `<option value="${value}" ${current === value ? "selected" : ""}>${title}</option>`,
      )
      .join("")}</select></label>`;
  }

  function render() {
    if (actionId.endsWith(".quota-dial")) {
      show(
        select(
          "pool",
          "Show",
          [
            ["claude", "Claude Code"],
            ["codex", "Codex"],
            ["gemini", "Antigravity: Gemini"],
            ["agy-3p", "Antigravity: Claude"],
            ["openrouter", "OpenRouter"],
          ],
          "claude",
        ) +
          `<p class="muted note">Turning the dial also changes this. Press the dial to step through the limits.</p>`,
      );
      return;
    }
    if (actionId.endsWith(".health")) {
      show(
        `<p class="muted note">Press the key to see the next source. The README explains each message.</p>
        <p class="muted note"><strong>OLD HELPER</strong> means version 0.3 left a background job. Remove it with this command in Terminal:</p>
        <textarea readonly rows="5" aria-label="Command to remove the old job">node "$HOME/Library/Application Support/com.elgato.StreamDeck/Plugins/com.todd.streamdeckcodex.sdPlugin/bin/deckmeter.mjs" cleanup-legacy</textarea>`,
      );
      return;
    }
    if (/\.(usage|context)$/.test(actionId)) {
      show(
        select(
          "provider",
          "Application",
          [
            // Older keys could follow the active app. Meters can't tell which it is.
            ...(settings.provider === "auto"
              ? [["auto", "Choose an app"]]
              : []),
            ["codex", "Codex"],
            ["claude", "Claude Code"],
          ],
          "codex",
        ) +
          `<p class="muted note">Codex numbers come from its session files. Claude numbers need the DeckMeter hook and Claude Code in a terminal; Claude Desktop alone is not enough.</p>`,
      );
      return;
    }
    show(`<p class="muted note">This action has no settings.</p>`);
  }

  function show(html) {
    app.innerHTML = html;
    app.querySelectorAll("[data-setting]").forEach((element) => {
      element.addEventListener("change", save);
    });
  }

  function save(event) {
    const element = event.currentTarget;
    settings = { ...settings, [element.dataset.setting]: element.value };
    socket.send(
      JSON.stringify({ event: "setSettings", context, payload: settings }),
    );
    if (element.dataset.setting === "provider") render();
  }
})();
