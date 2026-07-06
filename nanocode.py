#!/usr/bin/env python3
"""nanocode - minimal claude code alternative"""

import json
import os
import re
import subprocess
import urllib.parse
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
    """Read a file and return its contents."""
    path = args["path"]
    with open(path, "r") as f:
        return f.read()


def write_file(args):
    """Create or overwrite a file with the given content."""
    path = args["path"]
    content = args["content"]
    # auto-create parent directories
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "w") as f:
        f.write(content)
    return f"Wrote {len(content)} bytes to {path}"


def list_dir(args):
    """List files and directories at the given path."""
    path = args.get("path", ".")
    entries = sorted(os.listdir(path))
    lines = []
    for entry in entries:
        full = os.path.join(path, entry)
        if os.path.isdir(full):
            lines.append(f"📁 {entry}/")
        else:
            size = os.path.getsize(full)
            lines.append(f"📄 {entry}  ({size} bytes)")
    return "\n".join(lines) if lines else "(empty directory)"


def edit_file(args):
    """Replace a specific string in a file."""
    path = args["path"]
    old_str = args["old_str"]
    new_str = args["new_str"]
    with open(path, "r") as f:
        content = f.read()
    if old_str not in content:
        return f"error: old_str not found in {path}"
    count = content.count(old_str)
    content = content.replace(old_str, new_str)
    with open(path, "w") as f:
        f.write(content)
    return f"Replaced {count} occurrence(s) in {path}"


# --- GitHub CLI tool ---
def gh(args):
    """Execute a GitHub CLI (gh) command and return its output."""
    command = args["command"]
    # Strip leading "gh " if the user included it
    command = command.lstrip()
    if command.startswith("gh "):
        command = command[3:]
    elif command == "gh":
        command = ""
    full_cmd = f"gh {command}".strip()
    proc = subprocess.Popen(
        full_cmd,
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
        proc.wait(timeout=60)
    except subprocess.TimeoutExpired:
        proc.kill()
        output_lines.append("\n(timed out after 60s)")
    return "".join(output_lines).strip() or "(empty)"


# --- Web tools ---
# Search uses SearXNG instance at s.kirineko.tech (GET /search?q=...&format=json)
# Fetch directly retrieves the target URL (no proxy endpoint on SearXNG)
SEARXNG_URL = "https://s.kirineko.tech/search"


def web_search(args):
    """Search the web via SearXNG and return results."""
    query = args["query"]
    url = f"{SEARXNG_URL}?q={urllib.parse.quote(query)}&format=json"
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read())
    results = data.get("results", [])
    lines = []
    for i, item in enumerate(results[:10], 1):
        title = item.get("title", "(no title)")
        link = item.get("url", "")
        snippet = item.get("content", "")
        lines.append(f"{i}. {title}\n   {link}\n   {snippet}")
    return "\n".join(lines) if lines else "(no results)"


def web_fetch(args):
    """Fetch the content of a web page."""
    url = args["url"]
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0 (compatible; nanocode/1.0)"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()
    # try to decode, fall back to latin-1
    try:
        content = raw.decode("utf-8")
    except UnicodeDecodeError:
        content = raw.decode("latin-1")
    # crude HTML tag stripping
    content = re.sub(r"<script[^>]*>.*?</script>", "", content, flags=re.DOTALL)
    content = re.sub(r"<style[^>]*>.*?</style>", "", content, flags=re.DOTALL)
    content = re.sub(r"<[^>]+>", " ", content)
    content = re.sub(r"\s+", " ", content).strip()
    # truncate to avoid blowing up the context
    max_chars = 8000
    if len(content) > max_chars:
        content = content[:max_chars] + f"\n\n... (truncated, {len(content) - max_chars} more chars)"
    return content


TOOLS = {
    "bash": (
        "Run shell command",
        {"cmd": "string"},
        bash,
    ),
    "read_file": (
        "Read the contents of a file",
        {"path": "string"},
        read_file,
    ),
    "write_file": (
        "Create or overwrite a file with given content",
        {"path": "string", "content": "string"},
        write_file,
    ),
    "list_dir": (
        "List files and directories at a path",
        {"path": "string?"},
        list_dir,
    ),
    "edit_file": (
        "Replace old_str with new_str in a file",
        {"path": "string", "old_str": "string", "new_str": "string"},
        edit_file,
    ),
    "gh": (
        "Execute a GitHub CLI (gh) command, e.g. 'issue list', 'pr list', 'repo view', 'repo clone owner/name'. Do NOT include the 'gh' prefix in the command.",
        {"command": "string"},
        gh,
    ),
    "web_search": (
        "Search the web and return results",
        {"query": "string"},
        web_search,
    ),
    "web_fetch": (
        "Fetch the content of a web page",
        {"url": "string"},
        web_fetch,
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
