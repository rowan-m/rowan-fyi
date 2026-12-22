---
title: "Building Atoll"
location: https://rowan.fyi/made/atoll/
image: preview.jpg
imageAlt: "1990s Eyewitness-style white cover titled Building Atoll, featuring a brass nautical astrolabe framing a turquoise coral lagoon flanked by a nautilus shell, pearl clam, treasure chest, CD-ROM disc, beacon lantern, and timber raft"
description: "Trying to build a daily browser game with Antigravity that's actually fun to play, with a '90s CD-ROM look to match."
pubDate: 2026-12-21
blueskyUrl: https://bsky.app/profile/rowan.fyi/post/3n56hj24hqs25
mastodonUrl: https://mastodon.social/@rowan_m/117824125850958056
tags:
  - games
  - ai
  - web
  - astro
  - pwa
---

I've been seeing plenty of AI-generated games pop up on my feeds lately, and while they're often technically impressive, I haven't actually found many of them that engaging to play. Now, I don't have any game design experience, and honestly, I'm not even a very good [player of games](https://en.wikipedia.org/wiki/The_Player_of_Games). My last, and actually best, attempt was a QBasic creation on the family laptop entitled _Killer Tadpoles from the nth Dimension_, which is potentially still somewhere on a floppy disk at the back of a cupboard.

That said, I've enjoyed daily puzzles like [Wordle](https://www.nytimes.com/games/wordle/index.html) and [Clues by Sam](https://cluesbysam.com/). Their core mechanics are pretty simple, so I felt like I had a fair chance of creating something along those lines even with my limited experience. I've also finally moved away from Gemini CLI and started using [Antigravity](https://antigravity.google/) more, so I wanted to play with it on a new feature end-to-end and see if I could build a small browser game with a particular aesthetic that was actually fun to play.

The end result is [Atoll](/made/atoll/), and the code is [on GitHub](https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/atoll).

## The grid

The basic idea is straightforward: you start on a buoy in the middle of a lagoon and jump from tile to tile. Each tile shows a number from 1 to 4, and you have to move that exact distance in a straight line. Tiles sink behind you once you leave, apart from a timber raft that lasts two visits (now, does it make sense that an island would sink after you visit it? Who knows, erosion, maybe? I felt bad about the original coral concept as I definitely didn't want to be responsible for destroying virtual reefs in search of treasure when we don't have enough of the real ones). Along the way you pick up pearls, treasure chests, and a Tide Beacon that doubles your score, then try to dock at one of the four corner exit piers without stranding yourself.

For the look, I wanted to smush together two all-time classic bangers of design styles: [Frutiger Aero](https://en.wikipedia.org/wiki/Frutiger_Aero) (glossy mid-2000s buttons, bubbles, water, and tropical fish) and [Utopian Scholastic](https://cari.institute/aesthetics/utopian-scholastic) (the '90s Encarta CD-ROM and Eyewitness book aesthetic). The first version was a 7×7 square grid over an appropriately maximalist backdrop of sea creatures. The problem was that grid gameplay was a bit dull: with only four directions to jump, moving around felt like being on rails. I didn't really feel like I was solving anything, more like I was only clicking a button to get my reward pellet.

![7x7 square grid of numbered ocean tiles over an underwater backdrop with bubbles, seagulls, and tropical fish](atoll-01-square-grid.jpg)

Moving to a hexagonal board gave you six directions instead of four, which got rid of that on-rails feeling and meant you actually had choices to weigh up. However, in trying to improve the contrast of the sprites against the underwater backdrop, Gemini just removed the background entirely. So the initial hex cells and sidebar still felt very AI-coded (in both senses) to me.

![Hexagonal grid of numbered ocean tiles on a dark blue background next to a cream sidebar listing tile icons](atoll-03-first-hex.jpg)

The early tile art had its own issues too: it wasn't always clear what each tile was, the sprites blended into the background, and they didn't look distinct enough from one another. So the rocky islets became sandy palm islands (with the number of trees, 1 to 4, as a subtle touch matching the jump distance), the two-hit coral became timber rafts with an intact and worn state, the purple gems became treasure chests, and the skiff got six directional sprites so it points the way you're sailing. Getting there took a few rounds of pushback, because the generated art kept creeping back toward a default plastic-toy Gemini look instead of the '90s aesthetic I wanted.

That sidebar layout also wasted a lot of space. I wanted the board to stay big and playable on a phone screen while still making use of a full desktop monitor, and closer to an actual '90s CD-ROM interface. Framing the lagoon inside a circular brass astrolabe (I totally knew that word before starting this) with a radial progress ring and compact buttons along the bottom sorted both.

## Too much game (and too much code)

Once it was playable, I opened a pull request so I'd have a preview build I could test on my phone. Looking at the diff was a bit of a shock: [over 9,000](https://www.youtube.com/watch?v=SiMHTK15Pik) lines across 105 files for what is supposed to be a simple puzzle. All the static analysis checks I'd set up on the repo (ESLint, SonarJS, TypeScript, Dependency Cruiser, and the rest from [my March stack post](/posts/gemini-cli-and-jules-my-march-2026-stack/)) didn't guard against code bloat at all. If anything, some of the complexity rules combined with TypeScript probably contributed to the verbosity, pushing the model to split tiny bits of logic into extra files and defensive wrappers - so I need to go back to those to find something that encourages balance.

![Hexagonal lagoon board inside a circular brass astrolabe with a chart selector dropdown above and a Gust button below](atoll-04-pr92-bloat.jpg)

Gemini had suggested a bunch of extra features along the way and at the time they sounded neat: seven rotating weekly reef conditions, a Wind Gust button to bend a jump by ±1 hex, and shareable challenge links that replayed a friend's ghost route over your board. Even the rules modal had grown a scrolling timetable to explain which twist applied on which day of the week. Once they were actually in there, though, I realised they were just adding complexity and a lot of code without really adding anything in terms of enjoyment. On top of that, we had four manually pre-generated `1x` and `2x` AVIF and WebP copies of every sprite, and a whole standalone file just for a 15-line random number generator.

So I went through the diff and [started blasting](https://www.youtube.com/watch?v=G0Hp55r4tWs). The extra mechanics went straight in the bin: no gusts, no ghost overlays, blah blah blah. For the images, Astro already has `astro:assets` to handle resizing and optimisation, so all those pre-baked variants could go too. The random number generator actually did need to stay since JavaScript's `Math.random()` can't be seeded and everyone needs the same board for a given UTC date, though we're not writing enterprise Java here so those 15 lines of delicious-sounding Mulberry32 went straight into the main game file instead of sitting in their own module. I also got Gemini to revisit the features and refer to [Modern Web Guidance](https://developer.chrome.com/docs/modern-web-guidance) to help strip out places where an existing web platform feature could replace custom code, and just generally make for a better experience too. That swapped out custom modals, progress bars, and number formatting for `<dialog closedby="any">`, HTML invoker commands (`commandfor` and `command="show-modal"`), `<progress>`, and `Intl.NumberFormat`.

While trying to trim the CSS down, I also pasted the stylesheet into [CSSO's web interface](https://css.github.io/csso/csso.html) out of curiosity and it claimed it could shrink the file by over 50% without even minifying it. I assumed Gemini had just spat out really verbose CSS and that there was an easy win sitting there, so I asked it to run `csso-cli` over the file. In this case it was actually Gemini that caught my mistake: CSSO didn't understand native CSS Nesting and had simply deleted all 55 nested rule blocks.

In the end all of that brought the pull request down from over 9,000 lines to around 3,100. I'd been adding bells and whistles without actually validating that the core game worked. Tic-tac-toe doesn't need seven daily variants to keep people playing it.

## Let's see what DevTools has to say

On the upside, having a live preview build deploy on every pull request made it easy to test changes on my phone and poke around in Chrome DevTools against a production build rather than a local dev server.

Unlike the CSSO slip-up, there were plenty of places where my own web developer habits were what actually caught the issues. I knew to [switch on paint flashing](https://developer.chrome.com/docs/devtools/rendering/performance#paint-flashing) in Chrome DevTools and look for things that felt off, which immediately showed the whole board lighting up whenever I hovered over a tile or moved the skiff. From there I recorded a [performance trace](https://developer.chrome.com/docs/devtools/performance/save-trace) of the problem and gave it to Antigravity to analyse. Normally my instinct there is CSS `contain`, and we did add that, though mostly it called for a basic architectural clean-up to diff DOM attribute updates instead of touching every tile on every hover.

Much the same with the floating score popups I added later: I couldn't see them at all on the preview build, and pausing the animation in DevTools showed plain yellow text fading out right on top of a yellow boat before the boat had finished sliding. Fairly obviously, my still useful human brain _probably_ wouldn't have picked yellow text over a yellow boat. Moving the numbers into a dark navy badge above the skiff fixed it, and another trace showed it wasn't repainting every frame any more. After that pass, I was getting 100s across the board in Lighthouse.

## Actually playing it

Playing the game on my phone also pointed out what was missing on the web app side. First I added (well, anywhere I say "I", I mean "I asked the machine to do it". What can I say, I was a manager so I'm used to taking credit for other people's work.) a manifest with a basic icon, installed it on my home screen, saw that it looked kinda rubbish, and went back for a second pass with an opaque [maskable icon](https://web.dev/articles/maskable-icon). I also added a portrait install screenshot and an overnight UTC rollover so leaving the app open still loads the next day's board. I tried adding subtle vibration feedback with `navigator.vibrate`, tested it on my phone, felt nothing at all (felt no vibration, not felt empty and numb inside, that's a different problem), and took the 27 lines back out again.

Early feedback from a [colleague](https://blog.tomayac.com/) also reminded me that the rules were only obvious to me because I'd built it and was taking things for granted. Reading the rules modal properly, it was full of leftover phrasing from features we'd already cut: warning that extra detours cost hops, mentioning tiles sinking only on pearls, and telling you to "match it in fewer tries" after hitting 100%, which isn't possible once you've already taken those tries. Rewriting it into four plain steps helped, and I later swapped the text for illustrated cards that open automatically on your first visit.

The share receipt needed the same kind of pass to clean out bits left over from earlier iterations. Early versions were still spitting out cryptic dots and lightning bolts. Swapping those for emojis that actually match the current sprites (`🚤 🏝️ 🦪 🏮 💰 🪵 ⚓`) and writing `1 try` or `3 tries` made it much clearer what happened on a run.

## What did that 'Turbo' button on old PCs actually do anyway?

I felt like we were hitting the aesthetic at this point, but today's ultra-high-res displays and billions of colours weren't quite matching that Pentium-era perception. I tried a few different dithering techniques and settled on a 216-colour Bayer ordered dither, which immediately triggered some core memories (possibly the _Muppet Treasure Island_ game...). As a bonus, quantising the sprites into lossless WebPs cut the asset size by 75%, from 378 KB down to 96 KB. In the end I liked both looks, so I kept them both behind a `Low-Res` / `Hi-Res` toggle at the bottom with a tiny CD-ROM icon, _Monkey Island: Special Edition_ style.

Comparing the two side by side also caught a bug I'd missed all week: the Low-Res board sat noticeably better centred inside the bezel than the live site. Astro's `<Picture>` component outputs `<picture><source><img></picture>`, and even with `display: contents` on `<picture>`, the `<source>` element was still sitting in the CSS grid and nudging the board down by 8.4 pixels. Switching to plain `<img>` tags centred both themes with zero shift when toggling.

![Hi-Res Atoll mid-voyage on Daily Reef No. 19 showing 210 of 630 MAX, the emerald wake trail, sunken tiles, a properly centred board, and the Low-Res toggle at bottom right](atoll-05-hires.jpg)

![The exact same Daily Reef No. 19 board switched to Low-Res mode with 216-colour 4x4 Bayer dithering, pixelated sprites, and the toggle flipped to Hi-Res](atoll-06-cdrom.png)

At some point I should come back to this and rework it with [HTML-in-Canvas](https://developer.chrome.com/blog/html-in-canvas) so I can get the whole-screen effect rather than just the sprites and lagoon backdrop.

## Ok, wrap it up, I've got more scrolling to do

After all those iterations, I've ended up with something that _I_ enjoy playing, though at this point it's hard to tell if that's just because I made it or if there's actually something fun in there. There's also a creeping anxiety that I've accidentally copied some existing game without realising it.

So this is where I'd love your opinion. Give [Atoll](/made/atoll/) a go, try flipping the CD-ROM toggle at the bottom, and let me know on the socials: is it actually fun? Does it look like AI slop or does it hit that '90s look and feel? And, of course, shout if you run into any [bugs or have feature requests](https://github.com/rowan-m/rowan-fyi/issues).
