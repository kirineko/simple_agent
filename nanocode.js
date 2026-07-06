#!/usr/bin/env node
/** nanocode - minimal claude code alternative (Node.js version) */

const { exec } = require("child_process");
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const https = require("https");

const ZHIPU_API_KEY = process.env.ZHIPU_API_KEY || "";
const API_URL = "https://api.z.ai/api/anthropic/v1/messages";
const MODEL = process.env.MODEL || "glm-5.2";

// ANSI colors
const RESET = "\033[0m";
const BOLD = "\033[1m";
const DIM = "\033[2m";
const BLUE = "\033[34m";
const CYAN = "\033[36m";
const GREEN = "\033[32m";
const YELLOW = "\033[33m";
const RED = "\033[31m";

// --- Tool implementations ---

function bash(args) {
  return new Promise((resolve) => {
    const child = exec(
      args.cmd,
      { maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        let output = (stdout || "") + (stderr || "");
        // Print each line as it was captured
        if (output.trim()) {
          output
            .split("\n")
            .forEach((line) =>
              process.stdout.write(`  ${DIM}│ ${line}${RESET}\n`)
            );
        }
        if (error && error.killed) {
          output += "\n(timed out after 30s)";
        }
        resolve(output.trim() || "(empty)");
      }
    );
    // Kill after 30s
    setTimeout(() => child.kill(), 30000);
  });
}

function readFile(args) {
  let content = fs.readFileSync(args.path, "utf8");
  const lines = content.split("\n");
  const maxLines = 2000;
  if (lines.length > maxLines) {
    content =
      lines.slice(0, maxLines).join("\n") +
      `\n\n... truncated (${lines.length - maxLines} more lines)`;
  }
  return content || "(empty)";
}

function writeFile(args) {
  const dir = path.dirname(path.resolve(args.path));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(args.path, args.content);
  return `Wrote ${args.content.length} bytes to ${args.path}`;
}

function listDir(args) {
  const entries = fs.readdirSync(args.path).sort();
  const result = entries.map((entry) => {
    const full = path.join(args.path, entry);
    if (fs.statSync(full).isDirectory()) {
      return `📁 ${entry}/`;
    }
    const size = fs.statSync(full).size;
    return `📄 ${entry} (${size} bytes)`;
  });
  return result.length ? result.join("\n") : "(empty)";
}

const TOOLS = {
  bash: {
    description: "Run shell command",
    params: { cmd: "string" },
    fn: bash,
  },
  read_file: {
    description:
      "Read the complete contents of a file given a relative or absolute path. Use this when you need to inspect file contents.",
    params: { path: "string" },
    fn: readFile,
  },
  write_file: {
    description:
      "Write content to a file. Creates the file if it does not exist, or overwrites it entirely if it does.",
    params: { path: "string", content: "string" },
    fn: writeFile,
  },
  list_dir: {
    description:
      "List the contents of a directory, showing files and subdirectories.",
    params: { path: "string" },
    fn: listDir,
  },
};

function runTool(name, args) {
  try {
    return Promise.resolve(TOOLS[name].fn(args));
  } catch (err) {
    return Promise.resolve(`error: ${err}`);
  }
}

function makeSchema() {
  return Object.entries(TOOLS).map(([name, { description, params }]) => {
    const properties = {};
    const required = [];
    for (const [paramName, paramType] of Object.entries(params)) {
      const isOptional = paramType.endsWith("?");
      const baseType = paramType.replace(/\?$/, "");
      properties[paramName] = { type: baseType };
      if (!isOptional) required.push(paramName);
    }
    return {
      name,
      description,
      input_schema: {
        type: "object",
        properties,
        required,
      },
    };
  });
}

function callApi(messages, systemPrompt) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: MODEL,
      max_tokens: 8192,
      system: systemPrompt,
      messages,
      tools: makeSchema(),
    });

    const url = new URL(API_URL);
    const options = {
      method: "POST",
      hostname: url.hostname,
      path: url.pathname + url.search,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        "anthropic-version": "2023-06-01",
        "x-api-key": ZHIPU_API_KEY,
      },
    };

    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(data));
        } catch (err) {
          reject(err);
        }
      });
    });

    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function separator() {
  const cols =
    (process.stdout.columns && Math.min(process.stdout.columns, 80)) || 80;
  return `${DIM}${"─".repeat(cols)}${RESET}`;
}

function renderMarkdown(text) {
  return text.replace(/\*\*(.+?)\*\*/g, `${BOLD}$1${RESET}`);
}

function main() {
  console.log(
    `${BOLD}nanocode${RESET} | ${DIM}${MODEL} (Zhipu) | ${process.cwd()}${RESET}\n`
  );

  let messages = [];
  const systemPrompt = `Concise coding assistant. cwd: ${process.cwd()}`;

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: "",
  });

  function prompt() {
    console.log(separator());
    rl.question(`${BOLD}${BLUE}❯${RESET} `, async (userInput) => {
      console.log(separator());
      userInput = (userInput || "").trim();

      if (!userInput) {
        prompt();
        return;
      }
      if (userInput === "/q" || userInput === "exit") {
        rl.close();
        return;
      }
      if (userInput === "/c") {
        messages = [];
        console.log(`${GREEN}⏺ Cleared conversation${RESET}`);
        prompt();
        return;
      }

      messages.push({ role: "user", content: userInput });

      try {
        // agentic loop
        while (true) {
          const response = await callApi(messages, systemPrompt);
          const contentBlocks = response.content || [];
          const toolResults = [];

          for (const block of contentBlocks) {
            if (block.type === "text") {
              console.log(`\n${CYAN}⏺${RESET} ${renderMarkdown(block.text)}`);
            }

            if (block.type === "tool_use") {
              const toolName = block.name;
              const toolArgs = block.input;
              const argPreview = String(
                Object.values(toolArgs)[0] || ""
              ).slice(0, 50);
              console.log(
                `\n${GREEN}⏺ ${toolName.charAt(0).toUpperCase()}${toolName.slice(1)}${RESET}(${DIM}${argPreview}${RESET})`
              );

              const result = await runTool(toolName, toolArgs);
              const resultLines = result.split("\n");
              let preview = resultLines[0].slice(0, 60);
              if (resultLines.length > 1) {
                preview += ` ... +${resultLines.length - 1} lines`;
              } else if (resultLines[0].length > 60) {
                preview += "...";
              }
              console.log(`  ${DIM}⎿  ${preview}${RESET}`);

              toolResults.push({
                type: "tool_result",
                tool_use_id: block.id,
                content: result,
              });
            }
          }

          messages.push({ role: "assistant", content: contentBlocks });

          if (!toolResults.length) break;
          messages.push({ role: "user", content: toolResults });
        }
        console.log();
      } catch (err) {
        console.log(`${RED}⏺ Error: ${err}${RESET}`);
      }

      prompt();
    });
  }

  rl.on("close", () => process.exit(0));
  prompt();
}

main();
