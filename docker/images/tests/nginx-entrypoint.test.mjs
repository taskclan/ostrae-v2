import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const files = new URL("../files/", import.meta.url);
const config = readFileSync(new URL("config.js", files), "utf8");

function renderFiles(t, extraEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), "penpot-entrypoint-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  for (const dir of ["etc/nginx/overrides/http.d", "etc/nginx/overrides/server.d", "tmp", "var/www/app/js"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const name of ["nginx.conf", "nginx-security-headers.conf", "nginx-admin-console-locations.conf"]) {
    copyFileSync(new URL(`${name}.template`, files), join(root, "tmp", `${name}.template`));
  }
  copyFileSync(new URL("nginx-resolvers.conf.template", files), join(root, "tmp/resolvers.conf.template"));
  const configPath = join(root, "var/www/app/js/config.js");
  writeFileSync(configPath, config);

  // Run the real entrypoint with its container paths under a temporary root.
  const script = readFileSync(new URL("nginx-entrypoint.sh", files), "utf8")
    .replace(/\/(?:etc\/nginx|var\/www\/app|tmp\/[\w.-]+\.template)\b/g, (path) => root + path);
  const scriptPath = join(root, "entrypoint.sh");
  writeFileSync(scriptPath, script);
  execFileSync("bash", [scriptPath, "true"], { env: { PATH: process.env.PATH, ...extraEnv }, stdio: "pipe" });
  return {
    config: readFileSync(configPath, "utf8"),
    nginx: readFileSync(join(root, "etc/nginx/nginx.conf"), "utf8"),
    headers: readFileSync(join(root, "etc/nginx/nginx-security-headers.conf"), "utf8"),
  };
}

function renderConfig(t, trustedOrigins) {
  const env = trustedOrigins === undefined ? {} : { PENPOT_TRUSTED_ORIGINS: trustedOrigins };
  return renderFiles(t, env).config;
}

// The /assets location of the rendered nginx.conf.
function assetsLocation(nginx) {
  const start = nginx.indexOf("location /assets {");
  assert.notEqual(start, -1, "nginx.conf has an /assets location");
  return nginx.slice(start, nginx.indexOf("}", start));
}

for (const [name, value] of [
  ["a list of origins", "https://alias.example, https://second.example:9443"],
  ["invalid input with quotes, backslashes and UTF-8", "\"'\\\nnot an origin ☃\n"],
  ["a list longer than one Base64 line", "https://alias.example ".repeat(12)],
]) {
  test(`config.js stores ${name} in one Base64 string`, (t) => {
    const result = renderConfig(t, value);
    const expected = Buffer.from(value, "utf8").toString("base64");
    assert.equal(result, `${config}var penpotTrustedOrigins = "${expected}";\n`);
  });
}

for (const [name, value] of [["unset", undefined], ["empty", ""]]) {
  test(`config.js stays unchanged when trusted origins are ${name}`, (t) => {
    assert.equal(renderConfig(t, value), config);
  });
}

for (const [name, env] of [["unset", {}], ["proxy", { PENPOT_ASSETS_REDIRECT_MODE: "proxy" }]]) {
  test(`nginx follows asset redirects itself when the redirect mode is ${name}`, (t) => {
    const location = assetsLocation(renderFiles(t, env).nginx);
    assert.match(location, /proxy_intercept_errors on;/);
    assert.match(location, /error_page 301 302 307 = @handle_redirect;/);
  });
}

test("nginx hands asset redirects to the browser in client mode", (t) => {
  const location = assetsLocation(renderFiles(t, { PENPOT_ASSETS_REDIRECT_MODE: "client" }).nginx);
  assert.doesNotMatch(location, /error_page/);
  assert.doesNotMatch(location, /proxy_intercept_errors/);
  assert.doesNotMatch(location, /\$\{?PENPOT_ASSETS_REDIRECT_DIRECTIVES/);
});

test("an unknown asset redirect mode stops the container", (t) => {
  assert.throws(() => renderFiles(t, { PENPOT_ASSETS_REDIRECT_MODE: "direct" }),
                (error) => error.status === 1 && /invalid PENPOT_ASSETS_REDIRECT_MODE 'direct'/.test(String(error.stderr)));
});

const zendeskOrigin = /zendesk|zdassets/;

test("config.js stores the Zendesk widget key", (t) => {
  const result = renderFiles(t, { PENPOT_ZENDESK_WIDGET_KEY: "widget-key" });
  assert.equal(result.config, `${config}var penpotZendeskWidgetKey = "widget-key";\n`);
});

test("the content policy allows Zendesk when the widget key is set", (t) => {
  const { headers } = renderFiles(t, { PENPOT_ZENDESK_WIDGET_KEY: "widget-key" });
  assert.match(headers, /script-src [^;]*https:\/\/static\.zdassets\.com https:\/\/\*\.zendesk\.com/);
  assert.match(headers, /connect-src [^;]*wss:\/\/\*\.zendesk\.com/);
});

for (const [name, env] of [["unset", {}], ["empty", { PENPOT_ZENDESK_WIDGET_KEY: "" }]]) {
  test(`Zendesk is absent from the config and the content policy when the key is ${name}`, (t) => {
    const result = renderFiles(t, env);
    assert.equal(result.config, config);
    assert.doesNotMatch(result.headers, zendeskOrigin);
  });
}
