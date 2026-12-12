<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/ostrae-mark-dark.png">
    <img alt="Ostrae" src=".github/readme/ostrae-mark-light.png" width="96">
  </picture>
</p>

<h1 align="center">Ostrae</h1>

<p align="center"><b>One brief, every format, every market, every screen.</b></p>

<p align="center">
  <a href="https://www.mozilla.org/en-US/MPL/2.0"><img alt="License: MPL 2.0" src="https://img.shields.io/badge/license-MPL--2.0-blue.svg"></a>
  <a href="https://github.com/taskclan/ostrae-v2/issues"><img alt="Issues" src="https://img.shields.io/github/issues/taskclan/ostrae-v2"></a>
  <a href="https://github.com/taskclan/ostrae-v2/pulls"><img alt="Pull requests" src="https://img.shields.io/github/issues-pr/taskclan/ostrae-v2"></a>
</p>

<p align="center">
  <a href="https://app.ostrae.ai/"><b>Open Ostrae</b></a>  •
  <a href="docs/technical-guide/index.md"><b>Technical guide</b></a>  •
  <a href="CONTRIBUTING.md"><b>Contributing</b></a>  •
  <a href="https://github.com/taskclan/ostrae-v2/issues"><b>Issues</b></a>
</p>

<img width="100%" alt="An Ostrae campaign" src=".github/readme/ostrae-hero-campaign.webp">

Ostrae is the design canvas where your team and your Kin direct brands,
campaigns and products together, from first frame to final file.

Strategy, direction, production, review and launch no longer live in five
tools. In Ostrae they share one file. Ostrae is open source and built on open
web standards (SVG, CSS, HTML and JSON), so what you design is what
developers ship.

Ostrae runs on Taskclan Cloud, with one sign-in, one wallet and one team
across Taskclan.

## Table of contents ##

- [Why Ostrae](#why-ostrae)
- [Features](#features)
- [Getting started](#getting-started)
- [Contributing](#contributing)
- [Resources](#resources)
- [License](#license)

## Why Ostrae ##

Scattered tools, partners who never talk and slow production make big ideas
smaller than they started. With Ostrae, strategy, direction, production,
review and global launch run as one creative system, with people and Kin in
the same file.

## Features ##

### Design: layouts that bend to every screen ###

Real flex and grid layout, so one design holds its shape from a phone story
to a billboard.

- Flex and grid layouts that behave like the web
- Click-through prototypes for review
- Live cursors and comments for the whole team

<img width="100%" alt="The Ostrae editor with a selected board" src=".github/readme/ostrae-editor.png">

<img width="100%" alt="Prototype connections between boards in Ostrae" src=".github/readme/ostrae-prototype.png">

### Brand systems: your brand kit in every file ###

Components, design tokens and shared libraries carry your palette, type and
voice into every format, for every person and every Kin.

- Shared libraries across teams and brands
- Design tokens your developers can use as they are
- One change updates every file that uses it

<img width="100%" alt="The Ostrae dashboard with drafts, libraries and templates" src=".github/readme/ostrae-dashboard.png">

### Kin: hand the file to your Kin ###

Your Kin from Taskclan Intelligence open the same file you do. They resize,
version and localise inside your brand rules, show every step, and wait for
you before anything ships.

- Kin edit real layers, not flat pictures
- Every change shows up in history and can be undone
- Spend stays inside each Kin's monthly limit

### Code: designs that speak code ###

- Inspect mode for every layer
- Export to SVG, PNG, PDF and code
- An open API, webhooks and plugins

<img width="100%" alt="Inspect mode showing the CSS and HTML for a board" src=".github/readme/ostrae-inspect.png">

## Getting started ##

Use Ostrae at [app.ostrae.ai](https://app.ostrae.ai/).

To work on Ostrae itself, start the development environment with Docker:

```bash
./manage.sh pull-devenv
./manage.sh run-devenv
```

The [developer guide](docs/technical-guide/developer/index.md) covers the
[development environment](docs/technical-guide/developer/devenv.md), the
[architecture](docs/technical-guide/developer/architecture/) and each module:
[frontend](docs/technical-guide/developer/frontend.md),
[backend](docs/technical-guide/developer/backend.md) and
[common](docs/technical-guide/developer/common.md).

## Contributing ##

Every contribution helps.

- Report bugs and request features in
  [GitHub issues](https://github.com/taskclan/ostrae-v2/issues).
- Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open a pull request.
- Report security problems as [SECURITY.md](SECURITY.md) describes, not in a
  public issue.

Everyone who takes part must follow the
[code of conduct](CODE_OF_CONDUCT.md).

## Resources ##

- [Technical guide](docs/technical-guide/index.md)
- [Getting started](docs/technical-guide/getting-started/)
- [Configuration](docs/technical-guide/configuration.md)
- [Architecture](docs/technical-guide/developer/architecture/)
- [Data model](docs/technical-guide/developer/data-model/)
- [Troubleshooting](docs/technical-guide/troubleshooting.md)

## License ##

```
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at http://mozilla.org/MPL/2.0/.

Copyright (c) KALEIDOS SUBSIDIARY SL
```
