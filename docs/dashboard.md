# Dashboard

What `portmates` with no command shows in a terminal. The code follows this file, and the
tests compare the screens here with the real ones. The projects in them are made up. Without
a terminal on both ends, `portmates` prints its help instead.

## Screens, at 100 × 24

Everyday. The stopped projects are listed below the others, the five used last. In a
light terminal it is the same, in that terminal's own colours:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
› ● shop                                            3000      Ready               38m
  ◌ travel                                          3000      Starting            6s

  Stopped
  ○ gallery                                         3005      Stopped
  ○ bakery                                          3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Window    localhost:3000, with its own sign-ins
  Address   http://shop.localhost:3000
  Folder    ~/Projects/shop
  Server    127.0.0.1:42003, started in the background
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   u send localhost here   o output   e setup   / search
  X stop all   q quit
```

With 60 columns:

```text
Portmates                                          3 running

  localhost:3000  goes to accounting

  Running                           Port    Status
  ● accounting                      3000    Ready
› ● shop                            3000    Ready
  ◌ travel                          3000    Starting

  Stopped
  ○ gallery                         3005    Stopped
  ○ bakery                          3000    Stopped



────────────────────────────────────────────────────────────
  shop
  Window    localhost:3000, with its own sign-ins
  Address   http://shop.localhost:3000
  Folder    ~/Projects/shop
  Started   38 minutes ago, in the background
────────────────────────────────────────────────────────────
  enter open window   x stop   u send localhost here
  o output   e setup   / search   X stop all   q quit
```

Another program holds a port. It gets its own group, and the line at the top names it:

```text
Portmates                                                                                  2 running

▲ localhost:3000  is held by travel, which Portmates didn’t start

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
  ● shop                                            3000      Ready               38m

  Started outside Portmates
› ▲ travel                                          3000      Holds the port      5h 02m






────────────────────────────────────────────────────────────────────────────────────────────────────
  travel
  Program   node, process 61217
  Folder    ~/Projects/travel
  Blocks    accounting.localhost:3000 and shop.localhost:3000
  Still OK  Project windows
────────────────────────────────────────────────────────────────────────────────────────────────────
  x stop it   / search   X stop all   q quit
```

After `x` on that program, the lower part asks:

```text
────────────────────────────────────────────────────────────────────────────────────────────────────
  Stop travel?
  Portmates didn’t start it: node, process 61217, in ~/Projects/travel.
  Whatever it is doing ends. This frees port 3000 for your other projects.

  To run it again: cd ~/Projects/travel && portmates run -- <its dev command>
────────────────────────────────────────────────────────────────────────────────────────────────────
  y stop it   esc keep it running
```

After `x` on a project, the question takes the place of the keys:

```text
  Stop shop and everything it started?   y stop it   esc keep it running
```

After `/`. The matching part of each name is underlined:

```text
Portmates                                                                                  4 running

/ par█  2 matches

  Projects                                          Port      Status              Running for
› ● shop-party-supplies-acec8e                      3000      Ready               12m
  ○ shop-compare-all-sizes-8bb141                   3000      Stopped









────────────────────────────────────────────────────────────────────────────────────────────────────
  shop-party-supplies-acec8e
  Window    localhost:3000, with its own sign-ins
  Address   http://shop-party-supplies-acec8e.localhost:3000
  Folder    ~/Projects/shop/.claude/worktrees/party-supplies-acec8e
  Server    127.0.0.1:42007, in a terminal
────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   enter open window   esc clear search
```

More than five stopped. A line says how many there are besides the five used last,
and `s` lists them too:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
  ● travel                                          3000      Ready               12m

  Stopped
  ○ shop                                            3000      Stopped
  ○ bakery                                          3000      Stopped
› ○   bookings-004196                               3000      Stopped
  ○   calendar-47b45f                               3000      Stopped
  ○ gallery                                         3005      Stopped
    4 more stopped

────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery-bookings-004196
  Starts    bun run dev
  Folder    ~/Projects/bakery/.claude/worktrees/bookings-004196
  Last run  Yesterday

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   e setup   f forget   / search   s show all   X stop all   q quit
```

Nothing registered yet:

```text
Portmates                                                                                  0 running





  No projects yet.

  Go to a project’s folder and start it through Portmates:

  portmates run -- bun run dev

  Use your own dev command after the two dashes. The project appears here by itself.









────────────────────────────────────────────────────────────────────────────────────────────────────
  q quit
```

A stopped project is selected. `enter` starts it at once, because this exact
command ran before:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
  ● travel                                          3000      Ready               12m

  Stopped
› ○ shop                                            3000      Stopped
  ○ gallery                                         3005      Stopped
  ○ bakery                                          3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Starts    bun run dev
  Folder    ~/Projects/shop
  Last run  20 minutes ago

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   e setup   f forget   / search   X stop all   q quit
```

When the command is only a guess, `enter` asks first:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
  ● travel                                          3000      Ready               12m

  Stopped
  ○ shop                                            3000      Stopped
  ○ gallery                                         3005      Stopped
› ○ bakery                                          3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery
  Starts    bun run dev, from its package.json
  Folder    ~/Projects/bakery


────────────────────────────────────────────────────────────────────────────────────────────────────
  Start bakery with bun run dev?   y start it   esc cancel
```

A background run that ended by itself with an error:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
  ● travel                                          3000      Ready               12m

  Stopped
› ✕ shop                                            3000      Failed
  ○ gallery                                         3005      Stopped
  ○ bakery                                          3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Starts    bun run dev
  Folder    ~/Projects/shop
  Last run  Ended with an error 5 seconds ago. Press o to see why.

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start again   o output   e setup   f forget   / search   X stop all   q quit
```

After `o`, its output takes the whole screen. For a project that runs, the corner says
`Ready, 38m`:

```text
shop output                                                                                   Failed

$ bun --filter web dev
web dev $ vite dev --port 3000
web dev: Error: VITE_CONVEX_URL and VITE_CONVEX_SITE_URL must be set at build time
web dev:     at packages/web/src/lib/auth-server.ts:9
web dev: Exited with code 1















────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ scroll   esc back   q quit
```

Nothing runs. `portmates` followed by `enter` starts what was used last:

```text
Portmates                                                                                  0 running

  Nothing is running. Choose a project below and press enter to start it.

  Stopped                                           Port      Status              Running for
› ○ shop                                            3000      Stopped
  ○ gallery                                         3005      Stopped
  ○ bakery                                          3000      Stopped
  ○ travel                                          3000      Stopped
  ○ accounting                                      3000      Stopped
    7 more stopped





────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Starts    bun run dev
  Folder    ~/Projects/shop
  Last run  20 minutes ago

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   e setup   f forget   / search   s show all   q quit
```

Worktrees below their project, when both are in the same group:

```text
Portmates                                                                                  4 running

  localhost:3000  goes to bakery

  Running                                           Port      Status              Running for
  ● bakery                                          3000      Ready               2h 14m
› ●   bookings-004196                               3000      Ready               38m
  ◌   calendar-47b45f                               3000      Starting            6s
  ● gallery-bug-123                                 3005      Ready               5m

  Stopped
  ○ shop                                            3000      Stopped
  ○   party-supplies-acec8e                         3000      Stopped
  ○ accounting                                      3000      Stopped
────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery-bookings-004196
  Window    localhost:3000, with its own sign-ins
  Address   http://bakery-bookings-004196.localhost:3000
  Folder    ~/Projects/bakery/.claude/worktrees/bookings-004196
  Branch    claude/bookings-split
  Server    127.0.0.1:42009, started in the background
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   u send localhost here   o output   e setup   / search
  X stop all   q quit
```

The folder of a worktree is gone, so all that is left is to forget it:

```text
Portmates                                                                                  1 running

  localhost:3000  shows the project list

  Running                                           Port      Status              Running for
  ● bakery                                          3000      Ready               2h 14m

  Stopped
  ○ shop                                            3000      Stopped
› ✕ bakery-photo-grid                               3000      Folder gone
  ✕ bakery-photo-group                              3000      Folder gone
  ✕ gallery-bug-123                                 3005      Folder gone
  ○ accounting                                      3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery-photo-grid
  Folder    ~/Projects/bakery/.claude/worktrees/photo-grid
  This folder is gone, so the project can’t be started. Its sign-ins are still kept.


────────────────────────────────────────────────────────────────────────────────────────────────────
  f forget   c forget all 3 gone   / search   q quit
```

After `c`, for all of those together:

```text
Portmates                                                                                  1 running

  localhost:3000  shows the project list

  Running                                           Port      Status              Running for
  ● bakery                                          3000      Ready               2h 14m

  Stopped
  ○ shop                                            3000      Stopped
› ✕ bakery-photo-grid                               3000      Folder gone
  ✕ bakery-photo-group                              3000      Folder gone
  ✕ gallery-bug-123                                 3005      Folder gone
  ○ accounting                                      3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  Forget 3 projects whose folders are gone?
  bakery-photo-grid, bakery-photo-group and gallery-bug-123
  Their sign-ins and kept output are deleted.

  If a folder is on a disk that isn’t plugged in, keep them for now.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y forget them   esc keep them
```

After `e`: the scripts of the project's package.json, and what of them starts with it.
`↑↓` has gone one down:

```text
shop setup                                                                     from its package.json

  Choose what starts when you start shop.

  Script                      Starts                Runs
  dev                         ● Main                bun --filter web dev
› dev:convex                  + Alongside           bun --filter web dev:convex
  build                                             bun --filter web build
  test                                              bun test
  typecheck                                         tsc --noEmit








────────────────────────────────────────────────────────────────────────────────────────────────────
  dev:convex
  Starts and stops with shop, in the background. Its output is shown together with the main one.

────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   m make it the main one   space start alongside   enter save   esc cancel
```

The same in a worktree:

```text
shop-party-supplies-acec8e setup                                               from its package.json

  Choose what starts when you start shop-party-supplies-acec8e.

  Script                      Starts                Runs
  dev                         ● Main                bun --filter web dev
› dev:convex                  + Alongside           bun --filter web dev:convex
  build                                             bun --filter web build
  test                                              bun test
  typecheck                                         tsc --noEmit








────────────────────────────────────────────────────────────────────────────────────────────────────
  ▲ This is a worktree of shop
  If dev:convex changes something shared, such as a dev backend, your other worktrees get it too.
  That is why it isn’t taken over from shop. Choose it only if this one should be in charge.
────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   m make it the main one   space start alongside   enter save   esc cancel
```

Something that started alongside has failed, and the project goes on:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
› ▲ shop                                            3000      Ready, 1 failed     38m
  ● travel                                          3000      Ready               12m

  Stopped
  ○ gallery                                         3005      Stopped
  ○ bakery                                          3000      Stopped


────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Window    localhost:3000, with its own sign-ins
  Address   http://shop.localhost:3000
  Folder    ~/Projects/shop
  Server    127.0.0.1:42003, started in the background
  Alongside dev:convex ended with an error. Press o to see why.
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   u send localhost here   o output   e setup   / search
  X stop all   q quit
```

The output of both. The name in front of a line is cyan:

```text
shop output                                                                     Ready, 1 failed, 38m

$ bun --filter web dev
dev:convex │ $ bun --filter web dev:convex
web dev:   VITE ready in 612 ms
web dev:   ➜  Local:   http://localhost:3000/
dev:convex │ web dev:convex: ✔ Convex functions ready! (2.14s)
dev:convex │ web dev:convex: ✖ Error: Unable to push deployment config
dev:convex │ web dev:convex: Exited with code 1
portmates: dev:convex ended with an error, code 1. shop goes on without it.












────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ scroll   esc back   q quit
```

After a restart of the Mac, or after `X`. `r` starts again what ran:

```text
Portmates                                                                                  0 running

  Nothing is running. These 3 ran before:
  accounting, bakery-bookings-004196 and gallery

  r starts them again.

  Stopped                                           Port      Status              Running for
› ○ accounting                                      3000      Stopped
  ○ bakery                                          3000      Stopped
  ○   bookings-004196                               3000      Stopped
  ○ gallery                                         3005      Stopped
  ○ shop                                            3000      Stopped
    7 more stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Starts    bun run dev, with dev:convex
  Folder    ~/Projects/accounting
  Last run  Yesterday
────────────────────────────────────────────────────────────────────────────────────────────────────
  r start those 3   enter start   e setup   f forget   / search   s show all   q quit
```

After `X`:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
› ● accounting                                      3000      Ready               2h 14m
  ● bakery-bookings-004196                          3000      Ready               38m
  ● gallery                                         3005      Ready               12m

  Stopped
  ○ shop                                            3000      Stopped
  ○ bakery                                          3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Window    localhost:3000, with its own sign-ins
  Address   http://accounting.localhost:3000
  Folder    ~/Projects/accounting
  Server    127.0.0.1:42000, started in the background
────────────────────────────────────────────────────────────────────────────────────────────────────
  Stop all 3 projects? r starts them again later.   y stop them   esc keep them running
```

The project's own server answers on another port than Portmates expects:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
› ▲ recipe-book                                     3000      On port 5100        12s

  Stopped
  ○ shop                                            3000      Stopped
  ○ gallery                                         3005      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  recipe-book
  ▲ It answers on port 5100, but Portmates expects it on 3000.
  Its address doesn’t work until Portmates knows the right port. Put this in portmates.json, in
  ~/Projects/recipe-book, then stop and start it:

  { "apps": { "web": { "port": 5100 } } }
────────────────────────────────────────────────────────────────────────────────────────────────────
  x stop   o output   e setup   / search   X stop all   q quit
```

The program that holds the port belongs to a project that Portmates knows:

```text
Portmates                                                                                  2 running

▲ localhost:3000  is held by travel, which Portmates didn’t start

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
  ● shop                                            3000      Ready               38m

  Started outside Portmates
› ▲ travel                                          3000      Holds the port      25m

  Stopped
  ○ travel                                          3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  travel
  Program   node, process 82999
  Folder    ~/Projects/travel
  Blocks    accounting.localhost:3000 and shop.localhost:3000
  Still OK  Project windows
────────────────────────────────────────────────────────────────────────────────────────────────────
  m move it to Portmates   x stop it   / search   X stop all   q quit
```

After `m`:

```text
Portmates                                                                                  2 running

▲ localhost:3000  is held by travel, which Portmates didn’t start

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
  ● shop                                            3000      Ready               38m

  Started outside Portmates
› ▲ travel                                          3000      Holds the port      25m

  Stopped
  ○ travel                                          3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  Move travel to Portmates?
  This stops node, process 82999, and starts travel again in the background with:
  bun run dev
  Whatever it is doing now ends. Then it is at http://travel.localhost:3000, and port 3000 is free
  for your other projects.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y move it   esc leave it as it is
```

`enter` on a worktree whose packages aren't installed:

```text
Portmates                                                                                  1 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m

  Stopped
  ○ shop                                            3000      Stopped
› ○   party-supplies-acec8e                         3000      Stopped
  ○ gallery                                         3005      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  shop-party-supplies-acec8e
  Starts    bun run dev
  Folder    ~/Projects/shop/.claude/worktrees/party-supplies-acec8e
  Branch    claude/party-supplies
────────────────────────────────────────────────────────────────────────────────────────────────────
  It was not started: it has no node_modules, so it would run with shop’s packages.
  Run this in its folder first: bun install --frozen-lockfile
  enter start   o output   e setup   f forget   / search   q quit
```

Nobody has used gallery for a while:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
› ● gallery                                         3005      Ready               5h 40m
  ● shop                                            3000      Ready               38m

  Stopped
  ○ bakery                                          3000      Stopped
  ○ travel                                          3000      Stopped

────────────────────────────────────────────────────────────────────────────────────────────────────
  gallery
  Window    localhost:3005, with its own sign-ins
  Address   http://gallery.localhost:3005
  Folder    ~/Projects/gallery
  Branch    main
  Server    127.0.0.1:42001, started in the background
  Unused    for 3 hours. It stops by itself in 1 hour.
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   u send localhost here   o output   e setup   / search
  i keep it on   X stop all   q quit
```

After `i`:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               2h 14m
› ● gallery                                         3005      Ready               5h 40m
  ● shop                                            3000      Ready               38m

  Stopped
  ○ bakery                                          3000      Stopped
  ○ travel                                          3000      Stopped

────────────────────────────────────────────────────────────────────────────────────────────────────
  gallery
  Window    localhost:3005, with its own sign-ins
  Address   http://gallery.localhost:3005
  Folder    ~/Projects/gallery
  Branch    main
  Server    127.0.0.1:42001, started in the background
  Stays on  until you stop it
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   u send localhost here   o output   e setup   / search
  i let it stop when unused   X stop all   q quit
```

It was stopped because nobody used it:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
  ● accounting                                      3000      Ready               4h 20m
  ● shop                                            3000      Ready               2h 44m

  Stopped
› ○ gallery                                         3005      Stopped, unused
  ○ bakery                                          3000      Stopped
  ○ travel                                          3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  gallery
  Starts    bun run dev
  Folder    ~/Projects/gallery
  Branch    main
  Last run  Stopped 1 hour ago, after 4 hours without use
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   i keep it on from now on   o output   e setup   f forget   / search
  X stop all   q quit
```

## Opening

The first screen has art in place of the title. It is one port, in which each running project
has its boat, as many as fit beside the name:

```text
   ___         _              _                                                            3 running
  | _ \___ _ _| |_ _ __  __ _| |_ ___ ___        |\      |\      |\
  |  _/ _ \ '_|  _| '  \/ _` |  _/ -_|_-<        |_\     |_\     |_\
  |_| \___/_|  \__|_|_|_\__,_|\__\___/__/    ~~\____/~~\____/~~\____/~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

  localhost:3000  goes to accounting

  Running                                           Port      Status              Running for
› ● accounting                                      3000      Ready               2h 14m
  ● shop                                            3000      Ready               38m
  ◌ travel                                          3000      Starting            6s

  Stopped
  ○ gallery                                         3005      Stopped
  ○ bakery                                          3000      Stopped
────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Window    localhost:3000, with its own sign-ins
  Address   http://accounting.localhost:3000
  Folder    ~/Projects/accounting
  Server    127.0.0.1:42000, in a terminal
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   u stop sending localhost here   e setup   / search
  X stop all   q quit
```

- It takes three lines more than the title, and only when nothing else has to make way: the
  whole list, the details and the keys fit too. From 61 columns.
- It is there from the start, before the first read, and the boats come and go with the
  projects.
- It goes when the search, the output or the setup opens, or when something needs the room,
  and doesn't come back. So the list never jumps down again.
- It is plain ASCII, to look the same in every font. The name is bold, the water faint cyan.

## Layout

- Three parts: the top, the list, and the details with the keys fixed to the
  bottom. The list has what runs first, then programs from outside, then what is
  stopped, so that what runs is never below a long row of old projects. When the
  list is longer than its room, it scrolls to keep the selected row visible and
  says how many are above or below.
- Columns: marker 0, symbol 2, name 4, then Port, Status and Running for. Names
  get the room that is left. A name too long for it keeps its start and end,
  with … in between: worktrees differ at the end.
- Under 80 columns "Running for" goes, and the details show "Started" instead of
  "Server". When the keys don't fit on one line they wrap to a second, at any width,
  and the last one never stands there alone. When there are too few rows, the branch
  goes first and then the details, before the list does. For a project on another
  port, the lines at the top go before its details, which have what puts it right. Under
  40 columns or 10 rows it only says that it needs more room.
- Five stopped projects are listed, the ones used last. When there are more, a
  line says `4 more stopped`, and `s` lists all of them, or five again. One that
  was found by searching stays in the list while it is selected.
- Worktrees follow their project, indented and without its name in front, when both
  are in the same group. Otherwise a worktree has its full name, and so it does in
  the search. A project and its worktrees stand where the first of them would. A name
  is only shortened when it begins with the project's name. The five stopped ones that
  are listed are still the five used last, so one can be there without its project.
- The details have the branch, if there is one and there is room for it.
- A project whose folder is gone says `✕ Folder gone`. It can't be started or set up.
- A project that answers on another port than it should says `▲ On port 5100` instead of
  how it does, within about 10 seconds. The details then say only that, and the whole
  portmates.json that puts it right. Portmates doesn't write it. When several apps or ports
  are involved, the row says `On other ports`, and the details that it is a guess.
- A project in the background that nobody has used for an hour has a line `Unused` in its
  details, with when it stops by itself. When that is after less than 2 hours, the line comes
  halfway. The times are those of the proxy, which does the stopping: hours in which the Mac
  slept don't count, and after a restart of the proxy it begins again. When the proxy is an
  older one that doesn't tell, there is no line.
- One that is kept on has `Stays on` there instead. With `portmates idle off` there is
  neither. One that was stopped for not being used says `Stopped, unused`.
- When nothing runs, a line above the list points to the stopped projects.
- A project with several apps shows its ports as `3000 3001`, or `3000 +2`.
  The details give each app its own address.
- The line at the top is there for each public port of a running project, and
  for each one held by something else. It says `goes to <name>`, `shows the
  project list`, `is held by <name>, which Portmates didn’t start`, or `is used
  by <name> itself`. Each port can go to another project. When the one chosen for a
  port isn't running, plain localhost shows the project list there, so that is what
  it says.
- A port held by a program that macOS doesn't show us, usually another user's,
  says `▲ … is held by another user’s program`. It has no row, since it can't be
  stopped from here.
- The details of a running project say where it runs, after its address: `started
  in the background` or `in a terminal`. The ones of a stopped project say how it
  starts and when it was started last, or when it ended with an error. While the
  registry doesn't keep that end, it says `Ended with an error, started 5 seconds
  ago`. From a day on, times are `Yesterday` and `3 days ago`. If its command
  isn't known, they say how to start it by hand, and if its folder is gone, that. What
  starts with it is there too: `bun run dev, with dev:convex`. A command taken over
  from the main checkout says `as shop is started`.
- What runs alongside a project has a line in its details: `dev:convex` when all is
  well, or what has ended. When one failed, the row says `▲ Ready, 1 failed`. One that
  ended without an error changes nothing in the row.
- When there is something to resume, the lines above the list name it. They don't scroll
  with the list. When there are too few rows they go as a whole, after the details.
  Names that don't fit end with `and 3 more`.
- Commands are shown as they would be typed, quoted where needed, cut with `…`
  when too long. A question has the whole command, and the folder too when the
  details don't show it.
- Status words: Ready `●`, Starting `◌`, No answer `▲`, Stopped `○`, Stopping
  `◌`, Failed `✕`, Folder gone `✕`, Holds the port `▲`, On port 5100 `▲`.
  Every colour comes with a symbol and a word.

## Colours

- Only the terminal's own: default text, faint, bold, and the ANSI colours cyan
  (ready), yellow (starting, no answer, held, gone, one alongside failed, another port) and red (failed,
  a question that stops or deletes something, and why a worktree wasn't started).
  `NO_COLOR` and `TERM=dumb` leave the colours out.
- The selected row has `›`, bold text and a quiet tint across the full width.
  ANSI has no safe colour for the tint, so ask the terminal for its text and
  background colours once at the start (OSC 10 and 11) and mix them. No answer
  within 100 ms: no tint. A late answer must never be taken for typed keys.

## Keys

| Key           | Does                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| ↑ ↓, `k` `j`  | Choose. In the output: scroll, as page up and page down do              |
| enter         | Opens the running project's window, or starts the stopped one           |
| `x`, then `y` | Stops it. Different keys, so holding one down can't stop anything       |
| `u`           | Sends plain localhost to it, on its ports. If it has them: ends that    |
| `o`           | Shows its output, if it was started in the background. Again: back      |
| `/`           | Search, over all projects, stopped ones too. Letters are then only text |
| `s`           | Lists all stopped projects, or only the five used last                  |
| `f`, then `y` | Forgets a stopped project                                               |
| `c`, then `y` | Forgets every project whose folder is gone                              |
| `e`           | Opens its setup, to choose what starts                                  |
| `r`           | Starts again what ran before a restart, or before `X`                   |
| `X`, then `y` | Stops every project. A capital, so that `x` is never it by accident     |
| `m`, then `y` | Moves a program to Portmates: stops it, and starts its project          |
| `i`           | Keeps a project on although nobody uses it, or no longer                |
| esc           | Leaves the question, the output or the search                           |
| `q`, ctrl-c   | Quits. Nothing that runs is stopped                                     |

- Only keys that do something for the selected row are shown, and others do
  nothing. In a question only `y`, esc, `n` and ctrl-c work.
- A question is about the exact process or command it named. If that ended or
  changed in the meantime, the question goes away and nothing is stopped or
  started.
- `enter` starts a command that ran before without asking. One that was taken from
  the project's package.json is a guess, so that asks first. While a project is
  starting `enter` does nothing, so pressing it twice can't open a window that has
  nothing to show.
- `c` is there when a project whose folder is gone is selected and there is more than
  one, listed or not. The question names up to five, then `and 3 more`. Each folder is
  looked for again right before. One that can't be forgotten, for example because its
  window is open, doesn't stop the others.
- `r` is there only while nothing runs and there is something to resume. It starts all
  of it without asking, side by side and exactly as it ran, unless that changed since.
  A failure names the project and doesn't stop the others.
- `X` is there when two or more projects run. It stops them side by side, so that `r`
  starts them again. Programs from outside are never stopped by it. When another project
  starts or one ends while it asks, the question goes away.
- `m` is there for a program from outside whose folder belongs to a registered project that
  Portmates knows how to start and that doesn't run through it. The question names the
  program and the whole command. After `y`, first the packages are looked for: when they are
  missing, nothing is stopped. Then that one process is asked to end, with the same checks as
  for `x`: same pid and start time, still on that port. If it can't be stopped, nothing is
  started. If the project then doesn't start, the message says that it isn't running now, and
  with which command to run it by hand. If it starts but soon ends with an error, the message
  says that too. The selection goes along to the project.
- `i` is there where the details say something about it: with `Unused` or `Stays on`, and on
  a project that was stopped for not being used. `portmates idle keep` and `allow` do the
  same at any time. It also holds after a restart.
- `enter` and `u` aren't there for a project that answers on another port, because its window
  and its address would show nothing. With several apps they are, if one of them answers.
- Pasted text only goes into the search. It never stops, starts or saves anything. Some
  terminals don't mark it, so an enter that arrives together with letters does nothing
  either, and nor do `r`, `c`, `e`, `X`, `m` and `i`, or `m` and space in the setup.
- The selection begins on the first running project or, when none runs, on the one
  used last. It stays on the same project when the list changes around it, also
  when that is started or stopped.
- The forget question says that the browser profile and its sign-ins go, and that
  the project's own files stay. When its folder is gone, it says instead to keep the
  project if that is on a disk that isn't plugged in.

## Setup

| Key          | Does                                                            |
| ------------ | --------------------------------------------------------------- |
| ↑ ↓, `k` `j` | Choose a script. The list scrolls like the one of the projects  |
| `m`          | Makes it the main one. The previous main one then doesn't start |
| space        | Starts it alongside, or no longer. Does nothing on the main one |
| enter        | Saves, and goes back. Nothing is started                        |
| esc          | Goes back without saving                                        |

- `e` is there for every project whose folder is there. The package.json is read when
  the setup opens. If that has no scripts, a message says so and how to go on.
- When the project was started last with something that isn't one of its scripts, that
  is the first row, `as last time`. When it never ran and would start as its main
  checkout does, with something that isn't a script either, the row is `as in shop`.
  Such a row can only be the main one.
- Below the list is what the selected script does as it is chosen now. In a worktree,
  one that isn't the main one has the warning there. That it isn't taken over from the
  project is only said about a script that the project does start alongside.
- What starts alongside in a worktree is only ever what was chosen for that worktree.
- If the project runs, the message after saving says that it applies at the next start.
- When the project's setup or its usual command changes meanwhile, or it goes, the
  screen closes and says that nothing was saved. The scripts are compared once more
  when it is saved.
- Under 80 columns there is no `Runs`. Long commands are cut with `…`.

## Behaviour

- Reads the state again 2 seconds after the last read finished, and right after
  each action. Never two reads at once. If reading fails, the last state stays,
  with the reason in the line above the keys.
- Actions don't block: the rest stays usable while a project shows Stopping.
  Messages, errors too, appear in the line above the keys until the next key.
- A message goes by itself when a read shows that it no longer holds, such as one
  about a stopped project that runs again, or advice to end something that has
  ended. Only a read that began after the message counts.
- When something that was started ends with an error while its message is there,
  that becomes `▲ shop ended with an error. Press o to see why.` With another
  row selected it says `Select it and press o to see why.`, and in the search or
  another project's output `Its output says why.` When several of those that `r` started
  failed, it names them all. The message that a project was started goes when it turns out to
  answer on another port, so that there is room for what puts that right.
- A worktree without packages of its own isn't started, and nor is it moved. The message says
  why in red, below the details, and has the command that installs them in bold. Nothing is
  installed from here.
- After starting, the message says: `Started shop in the background. It keeps
  running when you quit.`
- The output is read once a second, and only while it is open. It follows the end
  until someone scrolls up, and again once they are back at the end.
- Output can hold anything. Colours, titles and cursor movements in it are left
  out, a line that was overwritten with a carriage return shows its last state,
  and long lines wrap. Only the last part is kept: 256 KB, and 5000 lines.
- Uses the alternate screen and raw mode, and hides the cursor. The terminal is
  put back as it was on every way out: quitting, signals and crashes.
- Quitting gives the terminal back at once, but what was already confirmed is
  carried out. If that takes longer than a moment, a line says what is being
  finished, such as `Stopping shop…` or `Stopping all 3 projects…`; ctrl-c leaves without waiting. If it
  fails, the reason is printed and the exit code is 1.
- Draws only when something changed, in one write, without flicker. Resizing
  draws again.
- Folder and program names can hold any character, so control characters never
  reach the terminal, and no line is wider than the screen.
