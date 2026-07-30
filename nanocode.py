#!/usr/bin/env python3
"""nanocode - minimal coding agent"""

import json
import os
import re
import subprocess
import urllib.request

API_KEY = os.environ.get("OPENCODE_API_KEY", "")
API_URL = "https://opencode.ai/zen/go/v1/chat/completions"
MODEL = os.environ.get("MODEL", "grok-4.5")

# ANSI colors
RESET, BOLD, DIM = "\033[0m", "\033[1m", "\033[2m"
BLUE, CYAN, GREEN, RED = "\033[34m", "\033[36m", "\033[32m", "\033[31m"


# --- Tools ---
def bash(args):
    proc = subprocess.Popen(
        args["cmd"],
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    lines = []
    try:
        for line in proc.stdout:
            print(f"  {DIM}│ {line.rstrip()}{RESET}", flush=True)
            lines.append(line)
        proc.wait(timeout=30)
    except subprocess.TimeoutExpired:
        proc.kill()
        lines.append("\n(timed out after 30s)")
    return "".join(lines).strip() or "(empty)"


TOOLS = {
    "bash": ("Run shell command", {"cmd": "string"}, bash),
}


def run_tool(name, args):
    try:
        return TOOLS[name][2](args)
    except Exception as err:
        return f"error: {err}"


def make_schema():
    """Build OpenAI-compatible tools list from TOOLS.

    Param types may end with '?' to mark optional fields, e.g. {"path": "string?"}.
    """
    schema = []
    for name, (description, params, _) in TOOLS.items():
        properties = {}
        required = []
        for param_name, param_type in params.items():
            optional = param_type.endswith("?")
            properties[param_name] = {"type": param_type.rstrip("?")}
            if not optional:
                required.append(param_name)
        schema.append(
            {
                "type": "function",
                "function": {
                    "name": name,
                    "description": description,
                    "parameters": {
                        "type": "object",
                        "properties": properties,
                        "required": required,
                    },
                },
            }
        )
    return schema


def call_api(messages, system_prompt):
    body = {
        "model": MODEL,
        "max_tokens": 8192,
        "messages": [{"role": "system", "content": system_prompt}, *messages],
        "tools": make_schema(),
        "tool_choice": "auto",
    }
    req = urllib.request.Request(
        API_URL,
        data=json.dumps(body).encode(),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {API_KEY}",
            "User-Agent": "nanocode/1.0",
        },
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read())


def separator():
    width = min(os.get_terminal_size().columns, 80)
    return f"{DIM}{'─' * width}{RESET}"


def render_markdown(text):
    return re.sub(r"\*\*(.+?)\*\*", f"{BOLD}\\1{RESET}", text)


def preview_result(result):
    result_lines = result.split("\n")
    preview = result_lines[0][:60]
    if len(result_lines) > 1:
        preview += f" ... +{len(result_lines) - 1} lines"
    elif len(result_lines[0]) > 60:
        preview += "..."
    return preview


def main():
    print(f"{BOLD}nanocode{RESET} | {DIM}{MODEL} (OpenCode Zen) | {os.getcwd()}{RESET}\n")
    messages = []
    system_prompt = f"Concise coding assistant. cwd: {os.getcwd()}"

    while True:
        try:
            print(separator())
            user_input = input(f"{BOLD}{BLUE}❯{RESET} ").strip()
            print(separator())
            if not user_input:
                continue
            if user_input in ("/q", "exit"):
                break
            if user_input == "/c":
                messages = []
                print(f"{GREEN}⏺ Cleared conversation{RESET}")
                continue

            messages.append({"role": "user", "content": user_input})

            # agent loop: call model until it stops requesting tools
            while True:
                msg = call_api(messages, system_prompt)["choices"][0]["message"]
                text = msg.get("content") or ""
                tool_calls = msg.get("tool_calls") or []

                if text:
                    print(f"\n{CYAN}⏺{RESET} {render_markdown(text)}")

                assistant = {"role": "assistant", "content": text or None}
                if tool_calls:
                    assistant["tool_calls"] = tool_calls
                messages.append(assistant)

                if not tool_calls:
                    break

                for call in tool_calls:
                    name = call["function"]["name"]
                    args = json.loads(call["function"]["arguments"])
                    arg_preview = str(next(iter(args.values()), ""))[:50]
                    print(f"\n{GREEN}⏺ {name.capitalize()}{RESET}({DIM}{arg_preview}{RESET})")

                    result = run_tool(name, args)
                    print(f"  {DIM}⎿  {preview_result(result)}{RESET}")

                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": call["id"],
                            "content": result,
                        }
                    )

            print()

        except (KeyboardInterrupt, EOFError):
            break
        except Exception as err:
            print(f"{RED}⏺ Error: {err}{RESET}")


if __name__ == "__main__":
    main()
