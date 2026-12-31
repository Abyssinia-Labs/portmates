# Dashboard

What `portmates` with no command shows in a terminal. The code follows this file, and the
tests compare the screens here with the real ones. The projects in them are made up. Without
a terminal on both ends, `portmates` prints its help instead.

## Screens, at 100 × 24

Everyday. The stopped projects are listed below the others, the eight used last. In a
light terminal it is the same, in that terminal's own colours:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ● shop                                  3000      Ready             1.2 GB    14%   38m
  ◌ travel                                3000      Starting           96 MB      …   6s

  Stopped
  ○ gallery                               3005      Stopped
  ○ bakery                                3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Window    localhost:3000, with its own sign-ins
  Address   http://shop.localhost:3000
  Folder    ~/Projects/shop
  Server    127.0.0.1:42003, started in the background
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u send localhost:3000 here   e setup
  l start at login   / search   X stop all   q quit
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
  Uses      1.2 GB of memory, 14% CPU
────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output
  u send localhost:3000 here   e setup   l start at login
  / search   X stop all   q quit
```

Another program holds a port. It gets its own group, and the line at the top names it:

```text
Portmates                                                                                  2 running

▲ localhost:3000  is held by travel, which Portmates didn’t start

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● shop                                  3000      Ready             1.2 GB    14%   38m

  Started outside Portmates
› ▲ travel                                3000      Holds the port                    5h 02m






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

  Projects                                Port      Status            Memory    CPU   Running for
› ● shop-party-supplies-acec8e            3000      Ready             240 MB     1%   12m
  ○ shop-compare-all-sizes-8bb141         3000      Stopped









────────────────────────────────────────────────────────────────────────────────────────────────────
  shop-party-supplies-acec8e
  Window    localhost:3000, with its own sign-ins
  Address   http://shop-party-supplies-acec8e.localhost:3000
  Folder    ~/Projects/shop/.claude/worktrees/party-supplies-acec8e
  Server    127.0.0.1:42007, in a terminal
────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   enter open window   esc clear search
```

More than eight stopped, here at 100 × 30. A line says how many there are besides the eight used last,
and `s` lists them too:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● travel                                3000      Ready             240 MB     1%   12m

  Stopped
  ○ shop                                  3000      Stopped
› ○ bakery  2 worktrees                   3000      Stopped
  ○ gallery                               3005      Stopped
  ○ older-1                               3000      Stopped
  ○ older-2                               3000      Stopped
  ○ older-3                               3000      Stopped
  ○ older-4                               3000      Stopped
  ○ older-5                               3000      Stopped
    3 more stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery
  Starts    bun run dev, from its package.json
  Folder    ~/Projects/bakery
  Worktrees 2 stopped

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   → show its worktrees   e setup   f forget   / search   s show all
  X stop all   q quit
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

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● travel                                3000      Ready             240 MB     1%   12m

  Stopped
› ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped
  ○ bakery                                3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Starts    bun run dev
  Folder    ~/Projects/shop
  Last run  20 minutes ago

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   e setup   l start at login   f forget   / search   X stop all   q quit
```

When the command is only a guess, `enter` asks first:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● travel                                3000      Ready             240 MB     1%   12m

  Stopped
  ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped
› ○ bakery                                3000      Stopped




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

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● travel                                3000      Ready             240 MB     1%   12m

  Stopped
› ✕ shop                                  3000      Failed
  ○ gallery                               3005      Stopped
  ○ bakery                                3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Starts    bun run dev
  Folder    ~/Projects/shop
  Last run  Ended with an error 5 seconds ago. Press o to see why.

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start again   o output   e setup   l start at login   f forget   / search
  X stop all   q quit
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
  ○ older-1                                         3000      Stopped
  ○ older-2                                         3000      Stopped
  ○ older-3                                         3000      Stopped
    4 more stopped


────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Starts    bun run dev
  Folder    ~/Projects/shop
  Last run  20 minutes ago

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   e setup   l start at login   f forget   / search   s show all   q quit
```

Worktrees below their project, when both are in the same group:

```text
Portmates                                                                                  4 running

  localhost:3000  goes to bakery

  Running                                 Port      Status            Memory    CPU   Running for
  ● bakery                                3000      Ready             240 MB     1%   2h 14m
› ●   bookings-004196                     3000      Ready             240 MB     1%   38m
  ◌   calendar-47b45f                     3000      Starting          240 MB     1%   6s
  ● gallery-bug-123                       3005      Ready             240 MB     1%   5m

  Stopped
  ○ shop  1 worktree                      3000      Stopped
  ○ accounting                            3000      Stopped

────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery-bookings-004196
  Window    localhost:3000, with its own sign-ins
  Address   http://bakery-bookings-004196.localhost:3000
  Folder    ~/Projects/bakery/.claude/worktrees/bookings-004196
  Branch    claude/bookings-split
  Server    127.0.0.1:42009, started in the background
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u send localhost:3000 here   e setup
  l start at login   / search   X stop all   q quit
```

The folders of three projects are gone, mostly of worktrees that were removed. All that is left
is to forget them, so they share one line, and `c` is there from every project:

```text
Portmates                                                                                  1 running

  localhost:3000  shows the project list

  Running                                 Port      Status            Memory    CPU   Running for
› ● bakery                                3000      Ready             240 MB     1%   2h 14m

  Stopped
  ○ shop                                  3000      Stopped
  ○ accounting                            3000      Stopped
  ✕ 3 whose folder is gone: bakery-photo-grid, bakery-photo-group and gallery-bug-123




────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery
  Window    localhost:3000, with its own sign-ins
  Address   http://bakery.localhost:3000
  Folder    ~/Projects/bakery
  Server    127.0.0.1:42000, in a terminal
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   u send localhost:3000 here   e setup   l start at login
  / search   s show all   c forget all 3 gone   q quit
```

After `c`:

```text
Portmates                                                                                  1 running

  localhost:3000  shows the project list

  Running                                 Port      Status            Memory    CPU   Running for
› ● bakery                                3000      Ready             240 MB     1%   2h 14m

  Stopped
  ○ shop                                  3000      Stopped
  ○ accounting                            3000      Stopped
  ✕ 3 whose folder is gone: bakery-photo-grid, bakery-photo-group and gallery-bug-123





────────────────────────────────────────────────────────────────────────────────────────────────────
  Forget 3 projects whose folders are gone?
  bakery-photo-grid, bakery-photo-group and gallery-bug-123
  Their sign-ins and kept output are deleted.

  If a folder is on a disk that isn’t plugged in, keep them for now.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y forget them   esc keep them
```

After `e`: the scripts of the project's package.json, and what of them starts with it. This
one isn't in git; [one that is](#what-worktrees-start-with) has worktrees there too.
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

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ▲ shop                                  3000      Ready, 1 failed   240 MB     1%   38m
  ● travel                                3000      Ready             240 MB     1%   12m

  Stopped
  ○ gallery                               3005      Stopped
  ○ bakery                                3000      Stopped


────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Window    localhost:3000, with its own sign-ins
  Address   http://shop.localhost:3000
  Folder    ~/Projects/shop
  Server    127.0.0.1:42003, started in the background
  Alongside dev:convex ended with an error. Press o to see why.
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u send localhost:3000 here   e setup
  l start at login   / search   X stop all   q quit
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
  ○ bakery  1 worktree                              3000      Stopped
  ○ gallery                                         3005      Stopped
  ○ shop                                            3000      Stopped
  ○ older-1                                         3000      Stopped
  ○ older-2                                         3000      Stopped
  ○ older-3                                         3000      Stopped
  ↓ 4 more below
────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Starts    bun run dev, with dev:convex
  Folder    ~/Projects/accounting
  Last run  Yesterday
────────────────────────────────────────────────────────────────────────────────────────────────────
  r start those 3   enter start   e setup   l start at login   f forget   / search
  s show all   q quit
```

After `X`:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
› ● accounting                            3000      Ready             240 MB     1%   2h 14m
  ● bakery-bookings-004196                3000      Ready             240 MB     1%   38m
  ● gallery                               3005      Ready             240 MB     1%   12m

  Stopped
  ○ shop                                  3000      Stopped
  ○ bakery                                3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Window    localhost:3000, with its own sign-ins
  Address   http://accounting.localhost:3000, and plain localhost:3000
  Folder    ~/Projects/accounting
  Server    127.0.0.1:42000, started in the background
────────────────────────────────────────────────────────────────────────────────────────────────────
  Stop all 3 projects? r starts them again later.   y stop them   esc keep them running
```

The project's own server answers on another port than Portmates expects:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ▲ recipe-book                           3000      On port 5100      240 MB     1%   12s

  Stopped
  ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped





────────────────────────────────────────────────────────────────────────────────────────────────────
  recipe-book
  ▲ It answers on port 5100, but Portmates expects it on 3000.
  Its address doesn’t work until Portmates knows the right port. Press enter to set it to 5100.


────────────────────────────────────────────────────────────────────────────────────────────────────
  enter set port 5100   x stop   R restart   o output   e setup   / search   X stop all   q quit
```

The program that holds the port belongs to a project that Portmates knows:

```text
Portmates                                                                                  2 running

▲ localhost:3000  is held by travel, which Portmates didn’t start

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● shop                                  3000      Ready             1.2 GB    14%   38m

  Started outside Portmates
› ▲ travel                                3000      Holds the port                    25m

  Stopped
  ○ travel                                3000      Stopped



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

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● shop                                  3000      Ready             1.2 GB    14%   38m

  Started outside Portmates
› ▲ travel                                3000      Holds the port                    25m

  Stopped
  ○ travel                                3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  Move travel to Portmates?
  This stops node, process 82999, and starts travel again in the background with:
  bun run dev
  Whatever it is doing now ends. Then it is at http://travel.localhost:3000, and port 3000 is free
  for your other projects.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y move it   esc leave it as it is
```

`enter` on a worktree whose packages aren't installed asks about them, see
[Packages of worktrees](#packages-of-worktrees). Where there is no room for a question, because the
search or something else was opened since, a message says it:

```text
Portmates                                                                                  1 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m

  Stopped
  ○ shop                                  3000      Stopped
› ○   party-supplies-acec8e               3000      Stopped
  ○ gallery                               3005      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  shop-party-supplies-acec8e
  Starts    bun run dev
  Folder    ~/Projects/shop/.claude/worktrees/party-supplies-acec8e
  Branch    claude/party-supplies
────────────────────────────────────────────────────────────────────────────────────────────────────
  It was not started: it has no node_modules, so it would run with shop’s packages.
  Run this in its folder first: bun install --frozen-lockfile
  enter start   ← hide this worktree   o output   e setup   l start at login   f forget
  / search   q quit
```

Nobody has used gallery for a while:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ● gallery                               3005      Ready             240 MB     1%   5h 40m
  ● shop                                  3000      Ready             1.2 GB    14%   38m

  Stopped
  ○ bakery                                3000      Stopped
  ○ travel                                3000      Stopped

────────────────────────────────────────────────────────────────────────────────────────────────────
  gallery
  Window    localhost:3005, with its own sign-ins
  Address   http://gallery.localhost:3005
  Folder    ~/Projects/gallery
  Branch    main
  Server    127.0.0.1:42001, started in the background
  Unused    for 3 hours. It stops by itself in 1 hour.
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u send localhost:3005 here   e setup
  l start at login   / search   i keep it on   X stop all   q quit
```

After `i`:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ● gallery                               3005      Ready             240 MB     1%   5h 40m
  ● shop                                  3000      Ready             1.2 GB    14%   38m

  Stopped
  ○ bakery                                3000      Stopped
  ○ travel                                3000      Stopped

────────────────────────────────────────────────────────────────────────────────────────────────────
  gallery
  Window    localhost:3005, with its own sign-ins
  Address   http://gallery.localhost:3005
  Folder    ~/Projects/gallery
  Branch    main
  Server    127.0.0.1:42001, started in the background
  Stays on  until you stop it
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u send localhost:3005 here   e setup
  l start at login   / search   i let it stop when unused   X stop all   q quit
```

It was stopped because nobody used it:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             240 MB     1%   4h 20m
  ● shop                                  3000      Ready             240 MB     1%   2h 44m

  Stopped
› ○ gallery                               3005      Stopped, unused
  ○ bakery                                3000      Stopped
  ○ travel                                3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  gallery
  Starts    bun run dev
  Folder    ~/Projects/gallery
  Branch    main
  Last run  Stopped 1 hour ago, after 4 hours without use
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   i keep it on from now on   o output   e setup   l start at login   f forget
  / search   X stop all   q quit
```

With 80 columns, the CPU moves from the list to the details:

```text
Portmates                                                              3 running

  localhost:3000  goes to accounting

  Running                       Port      Status           Memory   Running for
  ● accounting                  3000      Ready            412 MB   2h 14m
› ● shop                        3000      Ready            1.2 GB   38m
  ◌ travel                      3000      Starting          96 MB   6s

  Stopped
  ○ gallery                     3005      Stopped
  ○ bakery                      3000      Stopped


────────────────────────────────────────────────────────────────────────────────
  shop
  Window    localhost:3000, with its own sign-ins
  Address   http://shop.localhost:3000
  Folder    ~/Projects/shop
  Server    127.0.0.1:42003, started in the background
  Uses      1.2 GB of memory, 14% CPU, with everything it started
────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u send localhost:3000 here
  e setup   l start at login   / search   X stop all   q quit
```

Those whose folder is gone as rows, after `s`, to look at one or forget only that one:

```text
Portmates                                                                                  1 running

  localhost:3000  shows the project list

  Running                                 Port      Status            Memory    CPU   Running for
  ● bakery                                3000      Ready             240 MB     1%   2h 14m

  Stopped
  ○ shop                                  3000      Stopped
› ✕ bakery-photo-grid                     3000      Folder gone
  ✕ bakery-photo-group                    3000      Folder gone
  ✕ gallery-bug-123                       3005      Folder gone
  ○ accounting                            3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery-photo-grid
  Folder    ~/Projects/bakery/.claude/worktrees/photo-grid
  This folder is gone, so the project can’t be started. Its sign-ins are still kept.


────────────────────────────────────────────────────────────────────────────────────────────────────
  f forget   / search   s show fewer   c forget all 3 gone   q quit
```

Each port has its own project at plain localhost. More ports than there is room for share a line:

```text
Portmates                                                                                  5 running

  localhost:3000  goes to accounting
  localhost:3001  goes to shop
  localhost:3002  shows the project list
  3 more: 4321 goes to docs, 5173 goes to notes, 8787 shows the list

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ● shop                                  3001 3002 Ready             1.2 GB    14%   38m
  ● docs                                  4321      Ready             240 MB     1%   1d 02h
  ● notes                                 5173      Ready             240 MB     1%   5m
  ● tickets                               8787      Ready             240 MB     1%   3m
  ↓ 1 more below
────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Window    localhost:3001 and localhost:3002, with its own sign-ins
  Address   http://shop.localhost:3001  web, and plain localhost:3001
            http://shop.localhost:3002  admin
  Folder    ~/Projects/shop
  Server    127.0.0.1:42003 and 127.0.0.1:42004, started in the background
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u send its 2 ports here   e setup
  l start at login   / search   X stop all   q quit
```

After `l`, for the first project that is to start at login. Later ones don't ask:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ● shop                                  3000      Ready             1.2 GB    14%   38m
  ◌ travel                                3000      Starting           96 MB      …   6s

  Stopped
  ○ gallery                               3005      Stopped
  ○ bakery                                3000      Stopped



────────────────────────────────────────────────────────────────────────────────────────────────────
  Start shop when you log in?
  This adds Portmates to the login items of this Mac. When you log in, it starts the projects you
  chose here and ends.
  shop then also stays on when nobody uses it.

  To undo it, press l again. macOS lists it in System Settings › General › Login Items.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y start it at login   esc not now
```

Two start at login. The one that doesn't run now is selected:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting  at login                  3000      Ready             412 MB     2%   2h 14m
  ● shop                                  3000      Ready             1.2 GB    14%   38m

  Stopped
› ○ gallery  at login                     3005      Stopped
  ○ bakery                                3000      Stopped





────────────────────────────────────────────────────────────────────────────────────────────────────
  gallery
  Starts    bun run dev
  Folder    ~/Projects/gallery
  Last run  20 minutes ago
  At login  starts by itself, and stays on until you stop it
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   e setup   l don’t start at login   f forget   / search   X stop all   q quit
```

Portmates was turned off in the login items of macOS:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting
▲ Start at login  is turned off in macOS, so accounting and gallery won’t start by themselves

  Running                                 Port      Status            Memory    CPU   Running for
› ● accounting  at login                  3000      Ready             412 MB     2%   2h 14m
  ● shop                                  3000      Ready             1.2 GB    14%   38m

  Stopped
  ○ gallery  at login                     3005      Stopped
  ○ bakery                                3000      Stopped


────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Window    localhost:3000, with its own sign-ins
  Address   http://accounting.localhost:3000, and plain localhost:3000
  Folder    ~/Projects/accounting
  Server    127.0.0.1:42000, started in the background
  At login  turned off in System Settings › General › Login Items
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   o output   u stop sending localhost:3000 here   e setup
  l don’t start at login   / search   X stop all   q quit
```

After a restart of the Mac, when one project started at login. `r` starts the others that ran:

```text
Portmates                                                                                  1 running

  localhost:3000  goes to accounting

  accounting started at login. These 2 ran before too:
  shop and bakery

  r starts them again.

  Running                                 Port      Status            Memory    CPU   Running for
› ● accounting  at login                  3000      Ready             412 MB     2%   2h 14m

  Stopped
  ↓ 3 more below
────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Window    localhost:3000, with its own sign-ins
  Address   http://accounting.localhost:3000, and plain localhost:3000
  Folder    ~/Projects/accounting
  Server    127.0.0.1:42000, started in the background
  At login  starts by itself, and stays on until you stop it
────────────────────────────────────────────────────────────────────────────────────────────────────
  r start those 2   enter open window   x stop   R restart   o output
  u stop sending localhost:3000 here   e setup   l don’t start at login   / search   q quit
```

After `enter` on the project that answers on another port:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ▲ recipe-book                           3000      On port 5100      240 MB     1%   12s

  Stopped
  ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped





────────────────────────────────────────────────────────────────────────────────────────────────────
  Set recipe-book to port 5100?
  Portmates remembers it, and writes nothing into the project’s folder.
  It stops and starts again in the background. Then it is at http://recipe-book.localhost:5100


────────────────────────────────────────────────────────────────────────────────────────────────────
  y set it and restart   esc leave it as it is
```

Its portmates.json names the port, and that counts before what is set here:

```text
Portmates                                                                                  2 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ▲ recipe-book                           3000      On port 5100      240 MB     1%   12s

  Stopped
  ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  recipe-book
  ▲ It answers on port 5100, but Portmates expects it on 3000.
  Its portmates.json says so, and that counts first. Put this in it, in ~/Projects/recipe-book, then
  stop and start it:

  { "apps": { "web": { "port": 5100 } } }
────────────────────────────────────────────────────────────────────────────────────────────────────
  x stop   R restart   o output   e setup   / search   X stop all   q quit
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

  Running                                 Port      Status            Memory    CPU   Running for
› ● accounting                            3000      Ready             412 MB     2%   2h 14m
  ● shop                                  3000      Ready             1.2 GB    14%   38m
  ◌ travel                                3000      Starting           96 MB      …   6s

  Stopped
  ○ gallery                               3005      Stopped
  ○ bakery                                3000      Stopped
────────────────────────────────────────────────────────────────────────────────────────────────────
  accounting
  Window    localhost:3000, with its own sign-ins
  Address   http://accounting.localhost:3000, and plain localhost:3000
  Folder    ~/Projects/accounting
  Server    127.0.0.1:42000, in a terminal
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter open window   x stop   R restart   u stop sending localhost:3000 here   e setup
  l start at login   / search   X stop all   q quit
```

- It takes three lines more than the title, and only when nothing else has to make way: the
  whole list, the details and the keys fit too. From 61 columns. Only the line `Uses` waits until
  the art is gone when there is no room for both: it comes some seconds after the start, and would
  end the art right then.
- It is there from the start, before the first read, and the boats come and go with the
  projects.
- It goes when the search, the output or the setup opens, or when something needs the room,
  and doesn't come back. So the list never jumps down again.
- It is plain ASCII, to look the same in every font. The name is bold, the water faint cyan.

## What worktrees start with

After `e` on a main checkout in git, which has worktrees or could have them:

```text
shop setup                                                                     from its package.json

  Choose what starts when you start shop, and what starts in its worktrees.

  Script                      Starts                Runs
› dev                         ● Main, worktrees     bun --filter web dev
  dev:convex                  + Alongside           bun --filter web dev:convex
  dev:local                                         node scripts/dev-local.mjs
  build                                             bun --filter web build
  test                                              bun test
  typecheck                                         tsc --noEmit

  Finished worktrees          Not cleaned up        they stay until you delete them





────────────────────────────────────────────────────────────────────────────────────────────────────
  dev
  Starts when you start shop, and in its worktrees too. When it ends, what runs alongside is
  stopped. If it changes a shared backend, choose another for worktrees with w.
────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   c clean up finished ones   enter save   esc cancel
```

`↑↓` has gone to dev:local, and `w` was pressed:

```text
shop setup                                                                     from its package.json

  Choose what starts when you start shop, and what starts in its worktrees.

  Script                      Starts                Runs
  dev                         ● Main                bun --filter web dev
  dev:convex                  + Alongside           bun --filter web dev:convex
› dev:local                   ◆ In worktrees        node scripts/dev-local.mjs
  build                                             bun --filter web build
  test                                              bun test
  typecheck                                         tsc --noEmit

  Finished worktrees          Not cleaned up        they stay until you delete them




────────────────────────────────────────────────────────────────────────────────────────────────────
  dev:local
  Starts in each worktree of shop instead of dev, without what runs alongside.
  A worktree with a choice of its own keeps that.
────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   m make it the main one   space start alongside   w not in worktrees
  c clean up finished ones   enter save   esc cancel
```

Once that is saved, the details of a worktree:

```text
Portmates                                                                                  0 running

  Nothing is running. Choose a project below and press enter to start it.

  Stopped                                           Port      Status              Running for
  ○ shop                                            3000      Stopped
› ○   party-supplies-acec8e                         3000      Stopped
  ○   old-sizes-8bb141                              3000      Stopped








────────────────────────────────────────────────────────────────────────────────────────────────────
  shop-party-supplies-acec8e
  Starts    bun run dev:local, chosen for shop’s worktrees
  Folder    ~/Projects/shop/.claude/worktrees/party-supplies-acec8e
  Last run  20 minutes ago

────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   ← hide these worktrees   e setup   l start at login   f forget   / search   q quit
```

And of one on an older branch, without that script:

```text
Portmates                                                                                  0 running

  Nothing is running. Choose a project below and press enter to start it.

  Stopped                                           Port      Status              Running for
  ○ shop                                            3000      Stopped
  ○   party-supplies-acec8e                         3000      Stopped
› ○   old-sizes-8bb141                              3000      Stopped








────────────────────────────────────────────────────────────────────────────────────────────────────
  shop-old-sizes-8bb141
  ▲ shop’s worktrees start with dev:local, and this one doesn’t have that script.
  It isn’t started with dev instead. Press e to choose what starts here.
  Folder    ~/Projects/shop/.claude/worktrees/old-sizes-8bb141

────────────────────────────────────────────────────────────────────────────────────────────────────
  ← hide these worktrees   e setup   f forget   / search   q quit
```

## Stopped worktrees

A project and its stopped worktrees share a line, here at 100 × 34. tickets runs itself, so its
stopped worktrees have a line of their own:

```text
Portmates                                                                                  2 running

  localhost:3000  shows the project list
  localhost:4519  shows the project list

  Running                                 Port      Status            Memory    CPU   Running for
  ● tickets  at login                     4519      Ready             312 MB     1%   14h 20m
  ● accounting                            3000      Ready             1.1 GB     4%   5h 12m

  Stopped
  ○ 8 worktrees of tickets                4519      Stopped
  ○ travel  2 worktrees                   3000      Stopped
  ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped
  ○ shop-try                              3000      Stopped
› ○ bakery  6 worktrees, 5 finished       3000      Stopped, unused
  ○ notes  2 worktrees                    3000      Stopped
  ○ weather                               3000      Stopped







────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery
  Starts    bun run dev
  Folder    ~/Projects/bakery
  Last run  Stopped 2 days ago, after 4 hours without use
  Worktrees 6 stopped. 5 are finished: their work is in main
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   → show its worktrees   i keep it on from now on   o output   e setup
  l start at login   f forget   / search   c clean up 5 finished   X stop all   q quit
```

`→` opens them below their project, here at 100 × 36, and `←` folds them again:

```text
Portmates                                                                                  2 running

  localhost:3000  shows the project list
  localhost:4519  shows the project list

  Running                                 Port      Status            Memory    CPU   Running for
  ● tickets  at login                     4519      Ready             312 MB     1%   14h 20m
  ● accounting                            3000      Ready             1.1 GB     4%   5h 12m

  Stopped
  ○ 8 worktrees of tickets                4519      Stopped
  ○ travel  2 worktrees                   3000      Stopped
  ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped
  ○ shop-try                              3000      Stopped
  ○ bakery                                3000      Stopped, unused
  ○   opening-hours-5fa531                3000      Stopped
  ✓   order-form-82a02d                   3000      Finished
  ✓   delivery-dates-226ecf               3000      Finished
  ✓   price-list-c27fd5                   3000      Finished
  ✓   photo-sizes-b26d3d                  3000      Finished
› ✓   gift-cards                          3000      Finished
  ○ notes  2 worktrees                    3000      Stopped
  ○ weather                               3000      Stopped


────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery-gift-cards
  Starts    bun run dev
  Folder    ~/Projects/bakery/.claude/worktrees/gift-cards
  Branch    claude/gift-cards
  Last run  9 days ago
  Finished  Its work is in main, and nothing in it is unsaved
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   ← hide these worktrees   o output   e setup   l start at login   f forget   / search
  c clean up 5 finished   X stop all   q quit
```

`c` on a project with finished worktrees cleans those up, after this question. Until it is known
what would go, which takes a second or two, the question says that it is looking:

```text
────────────────────────────────────────────────────────────────────────────────────────────────────
  Clean up 4 finished worktrees of bakery?

  order-form-82a02d                       268 MB    its files in infra/keys are kept
  delivery-dates-226ecf                   78 MB
  price-list-c27fd5                       37 MB
  photo-sizes-b26d3d                      12 MB

  Their work is in main, nothing in them is unsaved, and none was used for 2 days.
  Their folders and local branches go, packages too. So do 34 other local branches whose work is in
  main. You can bring each one back for 7 days. Nothing on GitHub changes.

  ▲ gift-cards stays: a program works in it: zsh.

  With a, Portmates does this once a day for bakery, and only asks about the others.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y clean up now   a always, for bakery   f only forget them   esc leave them
```

At 80 × 24 there is only room for how many worktrees there are:

```text
Portmates                                                              2 running

  localhost:3000  shows the project list
  localhost:4519  shows the project list

  Stopped                       Port      Status           Memory   Running for
  ↑ 3 more above
  ○ travel  2 worktrees         3000      Stopped
  ○ shop                        3000      Stopped
  ○ gallery                     3005      Stopped
  ○ shop-try                    3000      Stopped
› ○ bakery  6 worktrees         3000      Stopped, unused
  ○ notes  2 worktrees          3000      Stopped
  ○ weather                     3000      Stopped
────────────────────────────────────────────────────────────────────────────────
  bakery
  Starts    bun run dev
  Folder    ~/Projects/bakery
  Last run  Stopped 2 days ago, after 4 hours without use
  Worktrees 6 stopped. 5 are finished: their work is in main
────────────────────────────────────────────────────────────────────────────────
  enter start   → show its worktrees   i keep it on from now on   o output
  e setup   l start at login   f forget   / search   c clean up 5 finished
  X stop all   q quit
```

With another project selected, `c` forgets the finished ones of all projects, and nothing else:

```text

────────────────────────────────────────────────────────────────────────────────────────────────────
  Forget 5 finished worktrees?
  bakery: order-form-82a02d, delivery-dates-226ecf, price-list-c27fd5, photo-sizes-b26d3d and
  gift-cards
  Portmates deletes their sign-ins and kept output. Their folders and branches stay.

  Their work is in main, nothing in them is unsaved, and none was started for 2 days.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y forget them   esc keep them
```

The day after it was chosen for three projects that they are cleaned up once a day, at 100 × 34:

```text
Portmates                                                                                  2 running

  localhost:3000  shows the project list
  localhost:4519  shows the project list
  ✓ Cleaned up 3 worktrees and 37 branches this morning, and freed 383 MB
  ▲ 3 worktrees need you   v look at them

  Running                                 Port      Status            Memory    CPU   Running for
  ● tickets  at login                     4519      Ready             312 MB     1%   14h 20m
  ● accounting                            3000      Ready             1.1 GB     4%   5h 12m

  Stopped
  ○ 8 worktrees of tickets                4519      Stopped
  ○ travel  2 worktrees, 1 needs you      3000      Stopped
  ○ shop                                  3000      Stopped
  ○ gallery                               3005      Stopped
  ○ shop-try                              3000      Stopped
› ○ bakery  1 worktree                    3000      Stopped, unused
  ○ notes  2 worktrees, 2 need you        3000      Stopped
  ○ weather                               3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery
  Starts    bun run dev
  Folder    ~/Projects/bakery
  Last run  Stopped 2 days ago, after 4 hours without use
  Worktrees 1 stopped
  Clean up  Once a day. Last time today at 9:00
────────────────────────────────────────────────────────────────────────────────────────────────────
  enter start   → show its worktree   v cleaned up   i keep it on from now on   o output   e setup
  l start at login   f forget   / search   X stop all   q quit
```

## Restarting

After `R` on a running project, which doesn't ask. Nothing is measured until it answers, and
the time is since the restart began:

```text
Portmates                                                                                  3 running

  localhost:3000  goes to accounting

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ◌ shop                                  3000      Restarting                        2s
  ◌ travel                                3000      Starting           96 MB      …   6s

  Stopped
  ○ gallery                               3005      Stopped
  ○ bakery                                3000      Stopped




────────────────────────────────────────────────────────────────────────────────────────────────────
  shop
  Starts again with the same command. Open pages wait for it.
  Runs      bun run dev
  Folder    ~/Projects/shop

────────────────────────────────────────────────────────────────────────────────────────────────────
  x stop   o output   / search   X stop all   q quit
```

It stays among the running ones. Until it answers, only `x` and `o` do something about it.

## Packages of worktrees

`enter` on a worktree without packages, when nothing was chosen for the project:

```text
Portmates                                                                                  0 running

  Nothing is running. Choose a project below and press enter to start it.

  Stopped                                           Port      Status              Running for
  ○ shop                                            3000      Stopped
› ○   party-supplies-acec8e                         3000      Stopped
  ○   old-sizes-8bb141                              3000      Stopped






────────────────────────────────────────────────────────────────────────────────────────────────────
  Install the packages of shop-party-supplies-acec8e?
  This worktree has none yet, so it can’t start. Portmates would run this in its folder, and then
  start it:

  bun install --frozen-lockfile

  That also runs the install scripts of its packages. The lockfile stays as it is.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y install and start   a always do that for shop’s worktrees   esc don’t
```

- `y` installs them this time, and `a` from now on for all worktrees of that project. Without a main
  checkout that Portmates knows, there is no `a`. Nothing else answers it, and `esc` starts nothing.
- The question also comes when Portmates began to install them and didn't get to the end. It then
  says that what is there is removed first.

While it installs, which `x` ends:

```text
Portmates                                                                                  2 running

  localhost:3000  shows the project list

  Running                                 Port      Status            Memory    CPU   Running for
  ● accounting                            3000      Ready             412 MB     2%   2h 14m
› ◌ shop-party-supplies-acec8e            3000      Installing                        11s

  Stopped
  ○ shop                                  3000      Stopped






────────────────────────────────────────────────────────────────────────────────────────────────────
  shop-party-supplies-acec8e
  Installs its packages first, as chosen for shop’s worktrees.
  Installs  bun install --frozen-lockfile
  Starts    bun run dev:local, after that
  Folder    ~/Projects/shop/.claude/worktrees/party-supplies-acec8e
────────────────────────────────────────────────────────────────────────────────────────────────────
  x stop   o output   / search   X stop all   q quit
```

- It counts as running. It has no memory and CPU yet, and nothing opens it. `o` shows what the
  install prints.
- The message after starting says that it starts after that, also when the dashboard is closed. When
  the install fails, that becomes `▲ … ended with an error. Press o to see why.`

`i` in the setup of the main checkout chooses it for all worktrees:

```text
shop setup                                                                     from its package.json

  Choose what starts when you start shop, and what starts in its worktrees.

  Script                      Starts                Runs
› dev                         ● Main                bun --filter web dev
  dev:convex                  + Alongside           bun --filter web dev:convex
  dev:local                   ◆ In worktrees        node scripts/dev-local.mjs
  build                                             bun --filter web build
  test                                              bun test
  typecheck                                         tsc --noEmit

  Packages of worktrees       ✓ Install at start    bun install --frozen-lockfile
  Finished worktrees          Not cleaned up        they stay until you delete them




────────────────────────────────────────────────────────────────────────────────────────────────────
  dev
  Starts when you start shop. When it ends, what runs alongside is stopped too.

────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   i don’t install in worktrees   c clean up finished ones   enter save   esc cancel
```

- The row is there when a lockfile says what to install, or when it was chosen before. It isn't part
  of the scripts, so the selection never goes there.

## Clean up

`v` opens this screen: what needs a person, and what can be brought back:

```text
Clean up                                                                     last time today at 9:00

  Needs you                                     Why it is still there           Last used
  ▲ notes   old-tags                            2 commits aren’t in main        15 days ago
› ▲ notes   search                              1 unsaved file                  8 days ago
  ▲ travel  maps                                4 programs left running         3 days ago

  Cleaned up                                    You can bring it back until     Used
  ✓ bakery  order-form-82a02d                   January 22                      268 MB
  ✓ bakery  delivery-dates-226ecf               January 22                      78 MB
  ✓ bakery  price-list-c27fd5                   January 22                      37 MB
  ✓ bakery  34 branches                         January 22



────────────────────────────────────────────────────────────────────────────────────────────────────
  notes-search
  Unsaved   e2e/probe.spec.ts, a new file
  Commits   All in main
  Folder    ~/Projects/notes/.claude/worktrees/search

  With c, the file is kept for 7 days and the folder goes.
────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   c keep the file, clean up   o open the folder   n stop asking about it   esc back
```

`x` on one with programs that were left running asks first:

```text
────────────────────────────────────────────────────────────────────────────────────────────────────
  Stop these 4 programs and clean up travel-maps?

  Google Chrome   processes 8344, 8345, 8346 and 8347
  Running since today at 9:00. What started them has ended.

  Portmates didn’t start them. Whatever they are doing ends.
  The worktree’s work is in main, and nothing in it is unsaved.
────────────────────────────────────────────────────────────────────────────────────────────────────
  y stop them, clean up   esc leave them running
```

Of those that were cleaned up, the selected one says what comes back:

```text
Clean up                                                                     last time today at 9:00

  Needs you                                     Why it is still there           Last used
  ▲ notes   old-tags                            2 commits aren’t in main        15 days ago
  ▲ notes   search                              1 unsaved file                  8 days ago
  ▲ travel  maps                                4 programs left running         3 days ago

  Cleaned up                                    You can bring it back until     Used
› ✓ bakery  order-form-82a02d                   January 22                      268 MB
  ✓ bakery  delivery-dates-226ecf               January 22                      78 MB
  ✓ bakery  price-list-c27fd5                   January 22                      37 MB
  ✓ bakery  34 branches                         January 22



────────────────────────────────────────────────────────────────────────────────────────────────────
  bakery-order-form-82a02d
  Commit    34c6cc64, in main
  Kept      dev.json and test.json in infra/keys
  Was in    ~/Projects/bakery/.claude/worktrees/order-form-82a02d

  It comes back in the same folder, at the same commit, with those files. Its packages aren’t kept.
────────────────────────────────────────────────────────────────────────────────────────────────────
  ↑↓ choose   r bring it back   o open the kept files   x delete it now   esc back
```

## Layout

- Three parts: the top, the list, and the details with the keys fixed to the
  bottom. The list has what runs first, then programs from outside, then what is
  stopped, so that what runs is never below a long row of old projects. When the
  list is longer than its room, it scrolls to keep the selected row visible and
  says how many are above or below.
- Columns: marker 0, symbol 2, name 4, then Port, Status, Memory, CPU and Running for. Names
  get the room that is left. A name too long for it keeps its start and end,
  with … in between: worktrees differ at the end.
- What a project uses is counted with everything it started. The CPU is in percent of one
  core, so it can be over 100, and `…` until it was measured twice. The first
  measurement takes about 2 seconds, and until then the list has no columns for it. After that
  they stay until the dashboard is closed: a number that is missing for a moment, as after the
  Mac slept, is `…`. Only projects have these numbers: of a program from outside,
  Portmates doesn't know what belongs to it. The list isn't sorted by them, and no number is
  a warning.
- Under 90 columns the CPU goes from the list, and under 80 the memory too. The details then
  have both, on a line `Uses`.
- Under 80 columns "Running for" goes, and the details show "Started" instead of
  "Server". When the keys don't fit on one line they wrap to a second, at any width,
  and the last one never stands there alone. When there are too few rows, the branch
  and `Uses` go first and then the details, before the list does. For a project on another
  port, the lines at the top go before its details, which have what puts it right. Under
  40 columns or 10 rows it only says that it needs more room.
- Eight stopped projects are listed, the ones used last, and those that start at login. A
  project counts as used when one of its stopped worktrees was. When there are more, a line says
  `4 more stopped`, and `s` lists all of them, or eight again. One that was found by searching
  stays in the list while it is selected.
- Projects whose folder is gone take none of those eight places. They share the line `✕ 3 whose
  folder is gone`, with as many names as fit, until `s` or the search shows them.
- Worktrees that run follow their project, indented and without its name in front, when that
  runs too. Otherwise a worktree has its full name, and so it does in the search. A project and
  its worktrees stand where the first of them would. A name is only shortened when it begins
  with the project's name.
- Stopped worktrees share the line of their project, which says how many there are and how many
  are finished: `6 worktrees, 5 finished`, or only `6 worktrees` when there is no room for more.
  When the project itself runs, isn't registered or its folder is gone, they have a line of
  their own, `8 worktrees of tickets`, and the details name them. `→` lists them below that line.
- Where clean-up found one that only a person can decide about, the line says so in yellow:
  `5 worktrees, 1 needs you`. The main checkout's details say when it was cleaned up last.
- For a day, a line at the top says what was cleaned up, and another how many worktrees need a
  person, for as long as they do. They come after the lines about ports.
- While they are folded, one that is selected, that starts at login or that is being started is
  still listed below the line.
- A finished worktree says `✓ Finished`, and its details say why: `Its work is in main, and
  nothing in it is unsaved`. docs/architecture.md, "Finished worktrees", has what that takes. Git
  is asked for it apart from the rest, so the first screen doesn't wait for it, and when the
  answers come only words change, never the order of the list.
- The details have the branch, if there is one and there is room for it.
- A project whose folder is gone says `✕ Folder gone`. It can't be started or set up.
- A project that answers on another port than it should says `▲ On port 5100` instead of
  how it does, within about 10 seconds. The details then say only that, and what puts it
  right. Usually that is `enter`, which sets the port. When a portmates.json names the port, or
  several apps or ports are involved, it is the whole portmates.json instead, which Portmates
  doesn't write. With several, the row says `On other ports`, and the details that it is a guess.
  When the port was set since the project started, all that is said is to start it again.
- A project in the background that nobody has used for an hour has a line `Unused` in its
  details, with when it stops by itself. When that is after less than 2 hours, the line comes
  halfway. The times are those of the proxy, which does the stopping: hours in which the Mac
  slept don't count, and after a restart of the proxy it begins again. When the proxy is an
  older one that doesn't tell, there is no line.
- One that starts at login says `at login` behind its name, when that leaves room for it, and
  `At login` in its details. It stays on because of that, so it has neither `Unused` nor
  `Stays on`. When the login item is turned off in macOS, that line and one at the top say so,
  within a minute.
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
  it says. There is at most one line for six rows of the terminal, and the last of those then
  has the other ports: `3 more: 4321 goes to docs, …`, or only their numbers when that is too
  long. Ports that something else holds come first.
- The address in the details says `and plain localhost:3000` when that leads there too.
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
  from the main checkout says `as shop is started`, and one that was chosen for all its
  worktrees `chosen for shop’s worktrees`. A worktree that doesn't have that script says so
  instead, with `▲`, and has no `enter`. A main checkout for whose worktrees something was
  chosen has a line `Worktrees start with dev:local`.
- What runs alongside a project has a line in its details: `dev:convex` when all is
  well, or what has ended. When one failed, the row says `▲ Ready, 1 failed`. One that
  ended without an error changes nothing in the row.
- When there is something to resume, the lines above the list name it, also when only projects
  run that started at login. They don't scroll
  with the list. When there are too few rows they go as a whole, after the details.
  Names that don't fit end with `and 3 more`.
- Commands are shown as they would be typed, quoted where needed, cut with `…`
  when too long. A question has the whole command, and the folder too when the
  details don't show it.
- Status words: Ready `●`, Starting `◌`, No answer `▲`, Stopped `○`, Stopping
  `◌`, Restarting `◌`, Finished `✓`, Failed `✕`, Folder gone `✕`, Holds the port `▲`, On port 5100 `▲`.
  Every colour comes with a symbol and a word.

## Colours

- Only the terminal's own: default text, faint, bold, and the ANSI colours cyan
  (ready), yellow (starting, restarting, no answer, held, gone, one alongside failed, another port,
  needs you) and red (failed,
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
| → and ←       | Lists the stopped worktrees below their line, and folds them again      |
| enter         | Opens the running project's window, or starts the stopped one. Sets the |
|               | port of one that answers on another, after `y`                          |
| `x`, then `y` | Stops it. Different keys, so holding one down can't stop anything       |
| `R`           | Restarts a running project, as it runs now. A capital, as `r` resumes   |
| `u`           | Sends plain localhost to it, on its ports. If it has them: ends that    |
| `l`           | Starts it when you log in to the Mac, or no longer                      |
| `o`           | Shows its output, if it was started in the background. Again: back      |
| `/`           | Search, over all projects, stopped ones too. Letters are then only text |
| `s`           | Lists all stopped and gone projects, or only the eight used last        |
| `f`, then `y` | Forgets a stopped project                                               |
| `c`, then `y` | Forgets finished worktrees and projects whose folder is gone            |
| `c`           | On a project with finished worktrees: cleans those up, after `y`. `a`:  |
|               | always, once a day                                                      |
| `v`           | Opens what clean-up did, and what needs a person                        |
| `e`           | Opens its setup, to choose what starts                                  |
| `r`           | Starts again what ran before a restart, or before `X`                   |
| `X`, then `y` | Stops every project. A capital, so that `x` is never it by accident     |
| `m`, then `y` | Moves a program to Portmates: stops it, and starts its project          |
| `i`           | Keeps a project on although nobody uses it, or no longer                |
| esc           | Leaves the question, the output or the search                           |
| `q`, ctrl-c   | Quits. Nothing that runs is stopped                                     |

- Only keys that do something for the selected row are shown, and others do
  nothing. In a question only `y`, esc, `n` and ctrl-c work, and `a` and `f` where they are shown.
- A question is about the exact process or command it named. If that ended or
  changed in the meantime, the question goes away and nothing is stopped or
  started.
- `enter` starts a command that ran before without asking. One that was taken from
  the project's package.json is a guess, so that asks first. While a project is
  starting `enter` does nothing, so pressing it twice can't open a window that has
  nothing to show.
- `←` works from each of the worktrees too, and then selects their line. A family stays open
  until then, also when its project starts or stops.
- `c` is there whenever a worktree is finished or a project's folder is gone, listed or not,
  whatever is selected. On a project without finished worktrees it only forgets, all of them.
  With both kinds it is one question that tells them apart. For a
  single one that is gone it asks what `f` asks, and isn't there when that one is selected. The
  question names the finished ones as far as there is room, and up to five that are gone, then
  `and 3 more`. Only what Portmates keeps of them goes: the question says that folders and
  branches stay. Each one is looked at again right before, and one that isn't finished any more,
  or whose folder is there again, is kept, which the message says. One that can't be forgotten,
  for example because its window is open, doesn't stop the others.
- When one of those that the question named isn't finished any more, or another folder is gone,
  the question goes away.
- `c` on a project with finished worktrees, or on one of those, cleans up that project instead.
  Opening the question starts the look at what would go, and `y` and `a` appear with the answer.
  - The question names each worktree with its size, without packages, and the files that only it
    has, which are kept. It also counts the other local branches whose work is in main. Worktrees
    that Portmates never started are among them. One that stays says why. Without room for the
    table it only has the names.
  - `y` cleans up exactly what the question named. Each one is looked at again right before, and
    one that changed stays, which the message says.
  - `a` does the same and chooses it for the project, as `portmates setup --clean-up on` does. From
    then on it happens once a day, and `a` is gone from the question.
  - `f` only forgets the listed ones, as elsewhere.
- `v` is there when something was cleaned up in the last 7 days, or needs a person.
- `r` is there only while nothing runs, or nothing but projects that start at login, and there
  is something to resume. It starts all
  of it without asking, side by side and exactly as it ran, unless that changed since.
  A failure names the project and doesn't stop the others.
- `R` is there for every running project, also one in a terminal, which then starts again in that
  terminal. It doesn't ask, unlike `x`: the project comes back by itself, and its address waits
  for it. What runs alongside is restarted too. A project that can't be started again now goes on
  as it is, and the message says why. If it doesn't come back, the row and the message say so, as
  after a start.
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
  same at any time. It also holds after a restart. It isn't there for a project that starts at
  login, which stays on anyway.
- `u` changes only the ports that the selected project has. The keys name the port, or say
  `its 2 ports`: it takes all of them, and gives them up when it has them all. The message says
  which project lost a port.
- `l` is there when it is known how the project starts, so not for a guess, and not while it
  answers on another port. The first one asks, because it adds a login item to macOS. Others
  don't, and nor does taking one off; with the last one the login item goes too. When something
  may still keep it from starting, the message says what. `portmates autostart` does the same.
- `enter` on another port asks before it sets it. A project in the background is then stopped
  and started again as it ran. One in a terminal goes on, and the details say to start it
  again there. When it can't be started again, the port stays set and the message says why. For
  a worktree that follows its main checkout, the port is set there, and the question says so.
  The question never opens by itself: a key pressed at that moment would answer it.
- Opening the window and `u` aren't there for a project that answers on another port, because its
  window and its address would show nothing. With several apps they are, if one of them answers.
- Pasted text only goes into the search. It never stops, starts or saves anything. Some
  terminals don't mark it, so an enter that arrives together with letters does nothing
  either, and nor do `r`, `R`, `c`, `e`, `X`, `m`, `i` and `l`, or `m`, `w`, `i`, `c` and space in
  the setup, or the letters that do something on the screen about clean-up.
- The selection begins on the first running project or, when none runs, on the one
  used last, which can be a worktree. It stays on the same project when the list changes around
  it, also when that is started or stopped. The line of a family is the same one when its project
  starts or stops, although it has another name then.
- The forget question says that the browser profile and its sign-ins go, and that
  the project's own files stay. When its folder is gone, it says instead to keep the
  project if that is on a disk that isn't plugged in.

## Setup

| Key          | Does                                                            |
| ------------ | --------------------------------------------------------------- |
| ↑ ↓, `k` `j` | Choose a script. The list scrolls like the one of the projects  |
| `m`          | Makes it the main one. The previous main one then doesn't start |
| space        | Starts it alongside, or no longer. Does nothing on the main one |
| `w`          | Starts it in the worktrees, or no longer. Not in a worktree     |
| `i`          | Has worktrees install their packages, or no longer. Also not    |
| `c`          | Has finished worktrees cleaned up once a day, or no longer      |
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
- `w` is there on a main checkout in git. It marks one script `◆ In worktrees`, and pressing it
  on another moves the mark. Without a mark, worktrees start as the main one does, which then
  says `● Main, worktrees` and has no `w` itself. It also says that when it is the one that was
  chosen for them, by `portmates setup --worktrees` for example, and then `w` ends the choice. One that
  also starts alongside says `+ Alongside ◆`.
- A script that was chosen for the worktrees and isn't in this package.json any more is the first
  row. It can only be taken back, and saving something else keeps it.
- What starts alongside in a worktree is only ever what was chosen for that worktree.
- If the project runs, the message after saving says that it applies at the next start.
- When the project's setup or its usual command changes meanwhile, or it goes, the
  screen closes and says that nothing was saved. The scripts are compared once more
  when it is saved.
- Under 80 columns there is no `Runs`. Long commands are cut with `…`.

## The screen about clean-up

| Key          | Does                                                                      |
| ------------ | ------------------------------------------------------------------------- |
| ↑ ↓, `k` `j` | Choose                                                                    |
| `c`          | Cleans up one that needs a person: keeps its unsaved files, or its branch |
| `x`, `y`     | Stops the programs that were left running in it, and cleans it up         |
| `n`          | Never asks about this one again. It stays as it is                        |
| `r`          | Brings back what was cleaned up                                           |
| `x`, `y`     | On one that was cleaned up: deletes what is kept, before its time         |
| `o`          | Shows its folder in the Finder, or the files that are kept of it          |
| esc, `v`     | Goes back                                                                 |

- It has the state of the last clean-up, not of this moment. Everything is looked at again before
  something goes, and when it isn't as it was shown, nothing goes, the message says so and the
  screen shows how it is now.
- `c` doesn't ask, since `r` undoes it for 7 days. `x` always does.
- `c` isn't there when its commits are on no branch. The details then say how to make one.
- The branches of a project that went together are one row, and come back together.
  `portmates restore` can bring back one of them.
- When the last clean-up had a problem, such as a remote that didn't answer, it stands at the top.
- Worktrees of projects for which clean-up isn't chosen are never on it.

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
- A worktree without packages of its own isn't started before they are installed, which only
  happens after a question or when it was chosen. It isn't moved, and its port isn't set: the
  message says why in red, below the details, and has the command that installs them in bold.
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
