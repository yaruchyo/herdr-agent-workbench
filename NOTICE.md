# Component sources

- The Git branch panel's remote-delete action and confirmation pattern adapt
  `deleteRemoteBranch` in `mods/git-graph/git.js` from
  [rabeeh-ta/herdr-git-graph](https://github.com/rabeeh-ta/herdr-git-graph/blob/285dc20788e5e0a0d4383d758bfff80e9286f738/mods/git-graph/git.js),
  revision `285dc20788e5e0a0d4383d758bfff80e9286f738` (MIT).
  Adapted to captured multi-repository targets and expected-tip deletion;
  license retained in `mods/workbench-branches/LICENSE-git-graph.txt`.

- The Git panel adapts [eduarddotgg/herdr-mods](https://github.com/eduarddotgg/herdr-mods)
  at `952fa5f0e5d0fccba27090fd6c4d20b177f2e451`.
  Its icon terms are in `mods/workbench-git/LICENSE-lucide.txt`.
  The [upstream license section](https://github.com/eduarddotgg/herdr-mods/blob/952fa5f0e5d0fccba27090fd6c4d20b177f2e451/README.md#license)
  covers icons only. Before redistributing the panel, confirm permission for
  the adapted source code or replace the affected portions.
- The Project panel started from Herdr's Files mod. Editor, Markdown, theme, and
  icon origins are recorded in `mods/workbench-files/NOTICE.md`, with the
  accompanying Apache-2.0 and MIT license texts.
- JetBrains navigation icons and their source URLs are recorded in
  `mods/workbench-nav/icons/NOTICE.txt` and `mods/workbench-nav/icons/LICENSE.txt`.
  File-type icon sources and licensing are in [file-types/NOTICE.txt](mods/workbench-files/file-types/NOTICE.txt).
- Graph compatibility references and Apache-2.0 terms are recorded in
  `mods/workbench-branches/GRAPH-NOTICE.txt` and `GRAPH-LICENSE.txt`.
- Tab interaction references are recorded in `mods/workbench-nav/TAB-DRAG.md`.
- Built-in Herdr mods and program icons are supplied by the installed Herdr app.

These notices describe the bundled components. A license for the combined project
will be chosen when its publication is prepared.

## IntelliJ Community upstream notice

```
This software includes code from IntelliJ IDEA
Copyright (C) JetBrains s.r.o.
https://www.jetbrains.com/idea/
```
