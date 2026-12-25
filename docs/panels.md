# Panels: a page of your own beside the terminal

A panel is a small web page that skydeck's window shows to the right of the terminal: a chart, a
table, a few buttons. It follows the session you select. If it needs data, it has a program that
prints the data. skydeck comes without any: you or Claude write one, or you fetch one from GitHub.

**The program of a panel runs with your rights**, like any script you start. It can delete your files
and use the network. Turn on only what you trust.

## Ask Claude for one

In any session, say what you want to see, and where this guide is (the folder you cloned skydeck to):

> Make me a skydeck panel that shows the failing tests of the session's folder.
> Read ~/skydeck/docs/panels.md first.

Claude makes a folder with two or three files, and a button **Panels** appears in the window's title
bar. Click it, read which program the panel will run, and click **Turn on and open**. From then on
**Ctrl+Shift+B** closes and opens the panel you used last. After a change to its files, click
**Reload** at its top. Errors of the page show there too: tell Claude what they say. If `panel.json`
names another program now, the panel is off until you turn it on again.

## The files

A panel is a folder in `~/.config/skydeck/panels/` (with `XDG_CONFIG_HOME` set, in
`$XDG_CONFIG_HOME/skydeck/panels/`). The folder's name is the panel's name: small letters, digits and
`-`, at most 40, not starting with `-`. It holds:

- **`panel.html`**, required: the page, one UTF-8 file of at most 2 MB, styles and scripts inside.
- **`panel.json`**, required, at most 16 KB: `title`, 1 to 60 characters, and `program`, a list of the
  program and its arguments, 1 to 32 words. Leave `program` out when the page needs no data.
- Anything else the panel needs, usually the program itself.

The first two must be plain files, no links; the folder not writable by all. At most 50 panels show.

## The page

The page has one object to talk through, `skydeck`:

| Call | What it does |
|---|---|
| `skydeck.on('session', f)` | Calls `f` with the selected session, at the start and at each change; with `null` when none is selected. |
| `skydeck.on('data', f)` | Calls `f` with each value the program printed. |
| `skydeck.send(value)` | Sends a value to the program: at most 16 KB as JSON, at most 50 in a second. |
| `skydeck.open(url)` | Offers an `https` link of at most 2048 characters. It opens nothing: skydeck shows the address at the top of the panel, and the user opens it there with **Open**. |

A session is `{ id, title, folder, group, state, prs }`. `state` is `working`, `waiting` (it needs the
user), `running`, `starting` or `not-running`. `folder` and `group` can be `null`. `prs` is a list of
its pull requests, each `{ url, number, title, state }`, where `state` is a word such as `merged`,
`checks-failing` or `review-required`, and `title` can be `null`.

The page is fenced in: it cannot reach skydeck's own page, your sessions or the network. So:

- **Nothing from outside loads**: no `fetch`, no `<script src>`, no style sheet, font or picture by its
  address. Put a library's text into the page, and pictures in as `data:` addresses. For the window's
  light and dark write both colours: `light-dark(#222, #ddd)`.
- **`onclick="…"` in the HTML does not run**, nor does `eval`. Use `addEventListener`.
- **Show text that others wrote with `textContent`**, never with `innerHTML`: a file name, a commit
  message, a pull request's title.
- `localStorage`, `alert` and plain links do not work; a form's `submit` event never comes. Let the
  program keep what must last, use `skydeck.open` for a link, and listen to a button's `click`.
- Do not call `document.open()` or `document.write()`: they cut the panel off from skydeck.
- **Do not count on `focus()`**: a field gets the keyboard when the user clicks in it. When the page
  takes it by itself, skydeck takes it back, but a letter typed in that instant can land in the panel.
- skydeck's shortcuts (Ctrl+Shift with a letter or digit, Ctrl+Tab, F5, Ctrl+R) never reach a panel.

## The program

skydeck starts the program, in any language, when the panel opens: in the panel's folder and without
a shell. It ends it when the panel or the window closes. A reload and a lost connection start it anew.

**What it reads.** One JSON object a line on its standard input. The first is always the session; a
new one comes at each change:

```json
{"type":"session","session":{"id":"0b5f3c1e-…","title":"Fix the login","folder":"/home/you/shop","group":null,"state":"working","prs":[]}}
{"type":"message","message":"refresh"}
```

The session is `null` when none is selected. A `message` is what the page gave to `skydeck.send`.

**What it prints.** One JSON value a line on its standard output, each at most 256 KB. Flush after
every line, or it stays in a buffer (`flush=True` in Python). What is not JSON, or is longer, is left
out, and the panel says so once.

- **End when standard input closes**: if skydeck's server crashes, this is the only sign.
- skydeck ends it and what it started with no warning: write a file under another name, then rename it.
- When it ends by itself, the panel shows how, and the last lines of its standard error.
- Its `PATH` is that of skydeck's server; `skydeck window --restart` in a new terminal renews it.
- Keep its data outside the panel's folder: an update replaces the folder.

**News from a session.** To tell a panel something, a session writes a file, and the program looks at
that file every second or two: for example `panel-news.json` in the session's `folder`.

**Try it alone** first, in its folder:
`(echo '{"type":"session","session":{"folder":"/home/you/shop"}}'; sleep 5) | python3 data.py`

## An example: what changed in the folder

It shows the files with changes not yet staged in git, with a bar for each, and looks again every 3
seconds. The folder is `~/.config/skydeck/panels/changes/`, and its `panel.json` is
`{ "title": "Changes", "program": ["python3", "data.py"] }`.

`data.py`:

```python
import json, queue, subprocess, sys, threading

inbox = queue.Queue()

def read_stdin():
    for line in sys.stdin:
        inbox.put(json.loads(line))
    inbox.put(None)  # standard input closed: nobody is there any more

def changes(folder):
    git = ["git", "--no-optional-locks", "-C", folder]  # never in the way of the session's git
    command = [*git, "diff", "--numstat", "--no-renames", "-z"]
    result = subprocess.run(command, capture_output=True, text=True, errors="replace")
    if result.returncode != 0:
        return {"problem": "not a git folder"}
    files = []
    for entry in result.stdout.split("\0")[:-1]:
        added, removed, name = entry.split("\t", 2)  # "-" for a file that is not text
        count = sum(int(n) for n in (added, removed) if n != "-")
        files.append({"name": name, "added": added, "removed": removed, "count": count})
    return {"files": files[:200]}

threading.Thread(target=read_stdin, daemon=True).start()
folder = None
while True:
    try:
        line = inbox.get(timeout=3)
        if line is None:
            break
        if line["type"] == "session":
            folder = (line["session"] or {}).get("folder")
    except queue.Empty:
        pass  # 3 seconds without a line: look again
    print(json.dumps(changes(folder) if folder else {"problem": "no session"}), flush=True)
```

`panel.html`:

```html
<!doctype html>
<style>
  body { font: 13px system-ui; margin: 12px; color: light-dark(#222, #ddd); }
  td { padding: 2px 8px 2px 0; }
  .bar { height: 8px; background: light-dark(#2a7de1, #6db1ff); }
</style>
<h3 id="title"></h3>
<button id="refresh">Refresh</button> <span id="problem"></span>
<table id="files"></table>
<script>
  const at = (id) => document.getElementById(id);
  const row = (file, most) => {
    const line = document.createElement('tr');
    for (const text of [file.name, `+${file.added}`, `-${file.removed}`]) {
      line.insertCell().textContent = text; // never innerHTML: a file can have any name
    }
    const bar = line.insertCell().appendChild(document.createElement('div'));
    bar.className = 'bar';
    bar.style.width = `${(60 * file.count) / most}px`;
    return line;
  };
  skydeck.on('session', (session) => (at('title').textContent = session?.title ?? ''));
  skydeck.on('data', ({ problem, files = [] }) => {
    at('problem').textContent = problem ?? (files.length === 0 ? 'no changes' : '');
    const most = Math.max(1, ...files.map((file) => file.count));
    at('files').replaceChildren(...files.map((file) => row(file, most)));
  });
  at('refresh').addEventListener('click', () => skydeck.send('refresh'));
</script>
```

## Share one, or fetch one

Put the panel's files at the top of a GitHub repository. Then anybody can run
`skydeck panel add owner/repo`. Or put many panels into one repository, each in a folder at its top,
named as a panel is, that holds all it needs: `skydeck panel add owner/repo/folder` fetches only
that one; without the folder they are listed. A panel gets the repository's or the folder's name
(`--name` gives it another). The command prints the program it will run, and the panel is off until
you turn it on. `skydeck panel update <name>` fetches it again; after a change in its files it is off
until you turn it on again. `skydeck panel remove <name>` takes any panel away. What an update
replaced or you removed is kept in `panels/.previous/` until the next one of that name.

## What the fence is good for, and what it is not

The page cannot read or press anything in skydeck's window, and makes no request to the network. That
protects you when a panel shows text of others. It does **not** protect you from the panel's author:

- The page can ask its own program to send anything anywhere: the program has your rights.
- A hostile page can win a letter or two of what you type each time it takes the keyboard. For half
  a second after a real click in it, it can keep the keyboard as if you had meant that.
- A page that never stops computing can make the whole window stand still. Close the window: at the
  next start skydeck does not open that panel by itself.

After a lost connection, letters typed into a panel before it is back go nowhere.
