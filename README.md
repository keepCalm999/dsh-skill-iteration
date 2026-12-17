# Skill registry and iteration for DSH

English | [中文](README.zh.md)

In DSH Web `0.3.0-rc.2`, choose **Improve skill** below an answer to draft a change from your feedback. Try both versions before deciding which one to use.

## Installation

Enter the absolute path of `dsh-skill-iteration-0.4.0.tgz` under **Plugins → Add plugin** on the DSH host. From a built Harness checkout, you can also run these commands in PowerShell.

```powershell
pnpm.cmd dsh plugin --profile web add (Resolve-Path .\output\dsh-skill-iteration-0.4.0.tgz).Path
pnpm.cmd dsh web
```

The plugin uses the original provider and model. Configure credentials in DSH. For DeepSeek, set `DEEPSEEK_API_KEY` and `DEEPSEEK_BASE_URL` and select a configured model such as `deepseek-flash`. Custom providers must support the request format and tool calls.

## First use

1. Import a trusted folder, ZIP or standalone `SKILL.md` in **Skill registry**. Control availability, manual invocation and editing separately. Importing the same name again requires confirmation and keeps older versions.
2. Ask a question with `/skill-name` or let DSH load it. Click **Improve skill** on the completed reply. Choose one current registered skill loaded in that turn. Other providers can supply a different skill with the same name.
3. Expand **Execution trace** and mark actions to prioritize. **Needs review** filters failed calls, diagnostics, background jobs, stop requests, duplicates and missing results. Give feedback and start a review. Add instructions or stop from the side panel. Review the Markdown changes. The header, scripts and assets stay intact.
4. Choose the original file again or confirm a text-only task. Run the comparison, check both answers, time and tokens, then activate or discard the draft. Activation applies to future loads. Restore an earlier release from **Versions and trials**.

**Example** Import `shiyan/skills/h5-view`. Ask `/h5-view` for the first left arm joint's measured angle nearest one second in R003. Request the row number, measured time and validity flag. Compare on the same H5 file and check that the answers cite measurements rather than commands.

## View iteration sessions

The left sidebar keeps the original task A. Open **Improve skill** below its reply or **Versions and trials** in **Skill registry**. Under **Iteration sessions**, open B for the review, C1 for the original trial or C2 for the draft trial. Switch between **Trajectory** and **Chat** and choose **Back to history** to return. Viewing a record makes no model request.

New helper sessions are read-only children. Repeated trials keep links under **Earlier trials** while result cards show the latest pair. Reviews without a saved version appear under **Sessions without a draft**.

On upgrade, the plugin matches earlier standalone sessions by ID and profile-specific run directory. DSH archives idle, unpinned, ungrouped matches and retains their logs. The registry lists **Unlinked earlier sessions** when a version is unknown. Open sessions and failed archives stay in place for a retry at startup.

## Compare H5 installation strategies

Both models receive the skill before checking dependencies, exporting the H5 file and reading the results. The configured interpreter is the default. Temporary `PYTHONPATH` settings from A do not carry over.

Select **Start clean and allow online dependency installs** to give each side a disposable virtual environment. Only h5py and numpy wheels from PyPI or the Tsinghua mirror are supported. Each index can be tried once per side. Python needs venv, ensurepip and access to the selected index.

Trial steps show the index, versions, durations and failures. A baseline failure or timeout still allows a draft run. Stop cancels the pair. Both sides must export and read results to activate the draft. Select the original input again to rerun a comparison.

## Scope and data

The trace covers the selected turn through the reply. Calls are numbered in request order and matched to results by ID. Durations end when the tool returns. Visible intermediate replies are included. Internal reasoning and system messages are excluded. Diagnostics are hints. Inspect the result before drawing conclusions.

The footer shows coverage. Filtering affects display only. Marked actions take priority within the review budget. Input and output excerpts are capped at 1200 and 2000 characters per action. Longer turns may omit details or actions. Drafts retain the marked numbers and titles. Add feedback, stop, inspect the changes or request another draft.

- B sends the selected question, answer, tool excerpts, instructions and feedback from A to the original model. C uses separate sessions and folders for the two versions without the old answer or feedback. Trials omit prior turns, images and workspace state. Check that the file matches the original. Reviews, revisions and trials incur usage.
- Imports require one skill with a lowercase hyphenated name and description. The limits are 512 files, 16 MiB expanded and 64 KiB for `SKILL.md`. Exclude hidden files and secrets.
- Trials support text or one input of up to 256 MiB in plain text, Markdown, CSV, TSV, JSON, JSONL, log or H5 format. Text tools only read the selected file. H5 trials use the verified `h5-view/scripts/h5_view.py` without video. Arbitrary scripts, other network access, multiple inputs and workspace writes remain unavailable. Check answer quality yourself.
- Only the DSH owner can use the API. DSH records the sessions. Versions, feedback, file copies and trial outputs persist under `skill-iteration/` in the profile. Only upload trusted inputs you may share with your model. DSH reports tokens when available. Time includes setup, model calls and tool execution.
- Configure `timeoutMs` (300 seconds per run), `traceChars` (20000 characters), `outputTokens` (8192) and `python` (interpreter path) in the profile patch. Stopping, timeouts and incomplete trials leave the current version active.
