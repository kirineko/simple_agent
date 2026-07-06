#!/usr/bin/env python3
"""nanocode - minimal claude code alternative"""

import json
import os
import re
import subprocess
import urllib.request

ZHIPU_API_KEY = os.environ.get("ZHIPU_API_KEY", "")
API_URL = "https://api.z.ai/api/anthropic/v1/messages"
MODEL = os.environ.get("MODEL", "glm-5.2")

# ANSI colors
RESET, BOLD, DIM = "\033[0m", "\033[1m", "\033[2m"
BLUE, CYAN, GREEN, YELLOW, RED = (
    "\033[34m",
    "\033[36m",
    "\033[32m",
    "\033[33m",
    "\033[31m",
)


# --- Tool implementations ---
def bash(args):
    proc = subprocess.Popen(
        args["cmd"],
        shell=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    output_lines = []
    try:
        while True:
            line = proc.stdout.readline()
            if not line and proc.poll() is not None:
                break
            if line:
                print(f"  {DIM}│ {line.rstrip()}{RESET}", flush=True)
                output_lines.append(line)
        proc.wait(timeout=30)
    except subprocess.TimeoutExpired:
        proc.kill()
        output_lines.append("\n(timed out after 30s)")
    return "".join(output_lines).strip() or "(empty)"



def read_file(args):
    """Read the contents of a file."""
    path = args["path"]
    with open(path, "r") as f:
        content = f.read()
    lines = content.split("\n")
    max_lines = 2000
    if len(lines) > max_lines:
        content = "\n".join(lines[:max_lines]) + f"\n\n... truncated ({len(lines) - max_lines} more lines)"
    return content or "(empty)"


def write_file(args):
    """Write content to a file (creates or overwrites)."""
    path = args["path"]
    content = args["content"]
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w") as f:
        f.write(content)
    return f"Wrote {len(content)} bytes to {path}"


def list_dir(args):
    """List directory contents."""
    path = args["path"]
    entries = sorted(os.listdir(path))
    result = []
    for entry in entries:
        full = os.path.join(path, entry)
        if os.path.isdir(full):
            result.append(f"📁 {entry}/")
        else:
            size = os.path.getsize(full)
            result.append(f"📄 {entry} ({size} bytes)")
    return "\n".join(result) if result else "(empty)"


def gh(args):
    """Run a GitHub CLI (gh) command.

    Executes `gh <args>` and returns the output. Requires the GitHub CLI
    to be installed and authenticated (run `gh auth login` first).
    """
    gh_args = args["args"]
    # Build the full command as a list to avoid shell injection
    cmd = ["gh"] + gh_args.split()
    print(f"  {DIM}│ $ {' '.join(cmd)}{RESET}", flush=True)
    try:
        result = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=30,
        )
        output = result.stdout
        if result.returncode != 0:
            output += (("\n" if output else "") + result.stderr).strip()
        # Stream output lines for display
        for line in (output or "").split("\n"):
            if line:
                print(f"  {DIM}│ {line}{RESET}", flush=True)
        return output.strip() or "(empty)"
    except FileNotFoundError:
        return "error: GitHub CLI (gh) is not installed. Install it from https://cli.github.com/"
    except subprocess.TimeoutExpired:
        return "(timed out after 30s)"


TOOLS = {
    "bash": (
        "Run shell command",
        {"cmd": "string"},
        bash,
    ),
    "read_file": (
        "Read the complete contents of a file given a relative or absolute path. Use this when you need to inspect file contents.",
        {"path": "string"},
        read_file,
    ),
    "write_file": (
        "Write content to a file. Creates the file if it does not exist, or overwrites it entirely if it does.",
        {"path": "string", "content": "string"},
        write_file,
    ),
    "list_dir": (
        "List the contents of a directory, showing files and subdirectories.",
        {"path": "string"},
        list_dir,
    ),
    "gh": (
        "Run a GitHub CLI (gh) command. Pass the gh subcommand and arguments, e.g. 'pr list', 'issue view 123', 'repo view'. Requires gh to be installed and authenticated.",
        {"args": "string"},
        gh,
    ),
}


def run_tool(name, args):
    try:
        return TOOLS[name][2](args)
    except Exception as err:
        return f"error: {err}"


def make_schema():
    result = []
    for name, (description, params, _fn) in TOOLS.items():
        properties = {}
        required = []
        for param_name, param_type in params.items():
            is_optional = param_type.endswith("?")
            base_type = param_type.rstrip("?")
            properties[param_name] = {
                "type": base_type
            }
            if not is_optional:
                required.append(param_name)
        result.append(
            {
                "name": name,
                "description": description,
                "input_schema": {
                    "type": "object",
                    "properties": properties,
                    "required": required,
                },
            }
        )
    return result


def call_api(messages, system_prompt):
    request = urllib.request.Request(
        API_URL,
        data=json.dumps(
            {
                "model": MODEL,
                "max_tokens": 8192,
                "system": system_prompt,
                "messages": messages,
                "tools": make_schema(),
            }
        ).encode(),
        headers={
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
            "x-api-key": ZHIPU_API_KEY,
        },
    )
    response = urllib.request.urlopen(request)
    return json.loads(response.read())


def separator():
    return f"{DIM}{'─' * min(os.get_terminal_size().columns, 80)}{RESET}"


def render_markdown(text):
    return re.sub(r"\*\*(.+?)\*\*", f"{BOLD}\\1{RESET}", text)


def main():
    print(f"{BOLD}nanocode{RESET} | {DIM}{MODEL} (Zhipu) | {os.getcwd()}{RESET}\n")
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

            # agentic loop: keep calling API until no more tool calls
            while True:
                response = call_api(messages, system_prompt)
                content_blocks = response.get("content", [])
                tool_results = []

                for block in content_blocks:
                    if block["type"] == "text":
                        print(f"\n{CYAN}⏺{RESET} {render_markdown(block['text'])}")

                    if block["type"] == "tool_use":
                        tool_name = block["name"]
                        tool_args = block["input"]
                        arg_preview = str(list(tool_args.values())[0])[:50]
                        print(
                            f"\n{GREEN}⏺ {tool_name.capitalize()}{RESET}({DIM}{arg_preview}{RESET})"
                        )

                        result = run_tool(tool_name, tool_args)
                        result_lines = result.split("\n")
                        preview = result_lines[0][:60]
                        if len(result_lines) > 1:
                            preview += f" ... +{len(result_lines) - 1} lines"
                        elif len(result_lines[0]) > 60:
                            preview += "..."
                        print(f"  {DIM}⎿  {preview}{RESET}")

                        tool_results.append(
                            {
                                "type": "tool_result",
                                "tool_use_id": block["id"],
                                "content": result,
                            }
                        )

                messages.append({"role": "assistant", "content": content_blocks})

                if not tool_results:
                    break
                messages.append({"role": "user", "content": tool_results})

            print()

        except (KeyboardInterrupt, EOFError):
            break
        except Exception as err:
            print(f"{RED}⏺ Error: {err}{RESET}")


if __name__ == "__main__":
    main()
