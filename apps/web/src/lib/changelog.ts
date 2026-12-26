/**
 * The app's change log, shown on its own Settings page. Add a version at the top: a number, the day it
 * landed (YYYY-MM-DD, UTC) and one or two plain sentences on what changed for the listener. The newest
 * version is the app's version everywhere it is shown. The record behind each is in docs/history/.
 *
 * Numbering (2026-10-22): a new feature a listener can use raises the minor number (0.8 to 0.9); fixes
 * and polish add or raise a patch digit (0.8 to 0.8.1 to 0.8.2). Pull requests landing the same day
 * share one entry, numbered by the largest change among them, so the number moves at most once a day.
 *
 * Kept current by CI (D355): a feat, fix or perf pull request fails the docs check when the newest entry
 * is more than two days old. Its author writes the missing days from `git log --since=<date> origin/main`.
 */
export interface Release {
  version: string;
  date: string;
  description: string;
}

export const CHANGELOG: readonly Release[] = [
  {
    version: "0.30.0",
    date: "2026-12-26",
    description:
      "Topics now show the podcasts people listen to most, as a grid of covers that each open the show. Search puts well-known shows first and lists up to 20 of them. Covers in lists are lighter, so pages fill in faster.",
  },
  {
    version: "0.29.0",
    date: "2026-11-27",
    description:
      "A new device starts with three short steps: the topics you like, shows to follow, and a file from another podcast app, each one skippable. Add a show takes a name or any link to it, from Apple Podcasts, Spotify, YouTube, its feed or its website. Settings imports and exports your shows as an OPML file, or as a full backup that keeps your History, the list in your Profile of what you played.",
  },
  {
    version: "0.28.0",
    date: "2026-11-27",
    description:
      "Home opens the app: your speed dial of shows with filters, Continue listening, your catchups and shelves to explore. Today's briefing moves to its own page. Library gains Favorites and Shows filters, and a long press on a show offers Pin and Not interested.",
  },
  {
    version: "0.27.0",
    date: "2026-11-27",
    description:
      "The bar is now Home, Search and Library, and Settings, About, Privacy and Change log live in your Profile. Search opens on topics with show covers, the top shows and what you opened lately, then finds shows, episodes and your catchups as you type; each topic has its own page. A show's episode now shows its chapters and transcript in the player where the publisher gives them, and finds its sponsor breaks: skip one with a button, or have them skipped for you in Settings.",
  },
  {
    version: "0.26.0",
    date: "2026-11-27",
    description:
      "A podcast's page is now a list of headlines, each with the time it starts: press the time to play from there, press the headline to open its summary, the link to the source and the votes. The tabs are gone; the podcast's name stays at the top as you scroll, and a press on it goes back up. Any public show now has a page with its episodes, and each episode a page with its notes. A show's episodes play in the same player, with skips of 15 seconds back and 30 on, a speed remembered per show, and Up next suggesting more from the show, your other favorites and the newest Catchups.",
  },
  {
    version: "0.25.0",
    date: "2026-11-26",
    description:
      "Settings, Privacy has a new switch, Help improve Singularity: off unless you turn it on, it lets the app tell your visits apart and record how you use it, with what you type into a field hidden.",
  },
  {
    version: "0.24.3",
    date: "2026-11-26",
    description:
      "On a phone, Up next no longer shows a ⋮ beside each row after you visit Settings or Create. A podcast's story cards have the same room above and below as at the sides, and a menu's subtitle no longer sits indented under its title.",
  },
  {
    version: "0.24.2",
    date: "2026-11-26",
    description:
      "Singularity now plays at play.singularityfm.app, and singularityfm.app says what it is with a way in; old addresses and links forward to the player. Groundwork for playing any public podcast: the app can now look up shows, their episodes and covers behind the scenes. Daily covers are now as light as weekly ones.",
  },
  {
    version: "0.24.1",
    date: "2026-11-23",
    description:
      "Singularity now lives at singularityfm.app; the old addresses forward there. Shared links use the new address. The weekly podcast no longer fails when the first writing model runs out of room: another model takes over sooner, and a run has more room before it stops.",
  },
  {
    version: "0.24.0",
    date: "2026-11-15",
    description:
      "A podcast's header is centred: the cover, the title, its facts, the Catch up picker, and one row of buttons with Download, the heart, a large Play in the middle, Share and More.",
  },
  {
    version: "0.23.5",
    date: "2026-11-13",
    description:
      "The Play button at the top of a podcast and the one on each story are just the play icon, the same size as the heart and Share beside them, so they never change size as they play, pause or load. Buttons and the Library's Sort hug their words. Playback problems now show on the strip at the top, the same as offline, and a podcast with no audio shows a screen with Open Downloads and Try again. When podcasts can't be loaded, you see a screen that says so instead of older podcasts, and the daily limit shows briefly as a message, not a banner. Searching the Library for a weekday or a month, like Monday, now finds the days that fall on it, not every briefing that says \"on Monday\" in a story.",
  },
  {
    version: "0.23.4",
    date: "2026-11-11",
    description:
      "On a phone, the floating Play button is just the play icon again, a round button that never changes size. While a podcast is being made, the icon shimmers.",
  },
  {
    version: "0.23.3",
    date: "2026-11-10",
    description:
      "Play buttons and chips no longer change size or nudge their neighbours when an icon or a word swaps. While a podcast is being made, the button says Processing with a shimmer instead of a spinner.",
  },
  {
    version: "0.23.2",
    date: "2026-11-10",
    description:
      "Stories now runs in fives all the way to 50, and Auto lands on a five too, so the wheel no longer stops at an odd number like 44. On Regenerate, Length and Stories appear together, since changing one moves the other.",
  },
  {
    version: "0.23.1",
    date: "2026-11-10",
    description:
      "The first tap after you open the app now makes the sound that tap should, and no other. A sound asked for before the phone's audio had woken is no longer swapped for a later one, and a sound from before your tap no longer plays on it.",
  },
  {
    version: "0.23",
    date: "2026-11-09",
    description:
      'Write how many stories you want in a Regenerate comment, like "20 stories", "a dozen" or "5 more stories", and Stories shows that count, with a longer length if it needs one. Mentioning stories that aired, like "the first 3 stories were boring", no longer changes the count, and asking for more or fewer always moves it by a step you can hear.',
  },
  {
    version: "0.22.1",
    date: "2026-11-07",
    description:
      "A settings change made just before you close or switch away from the app is no longer lost: it is kept on the device and saved as soon as it can be.",
  },
  {
    version: "0.22",
    date: "2026-11-06",
    description:
      "Stories sits beside Length for the daily and weekly podcasts, Catch up and Regenerate: leave it on Auto, or pick how many stories to hear, in fives, and each is told shorter to fit the length. On a phone it turns on a wheel like the time picker. Asking a Regenerate for more or fewer stories now changes the count, not the length. A regenerated podcast starts from the beginning, and it is ready sooner because it reuses the stories its first run gathered.",
  },
  {
    version: "0.21.2",
    date: "2026-11-06",
    description:
      "The details of a failed podcast show as the app's code box, with its own copy button, in place of a separate Copy details button. Turning on Favorite glows pink from the heart, on a podcast's page, in its menu and in the player, and on a phone the menu stays open so you see it. The first action in every podcast menu now reads Favorite, or Unfavorite once it is one, and Stop sharing is gone from every podcast menu. On a phone the title sits a little further below the cover, and small lines of text are one size larger. On a phone, the player bar's title is the podcast's name again, with the story's short name after the clock, and its progress line sits along the bottom edge, where it also divides the bar from the navigation.",
  },
  {
    version: "0.21.1",
    date: "2026-11-05",
    description:
      "On a phone, the podcast queue opens over the page, so the Catch up button stays where it is. It shows three and a half rows before it scrolls, opens and folds on a smoother, slower curve, has room under its last row, and a drag on its head no longer scrolls the page. A row keeps its stage on the first line and puts Taking longer than usual on a second line, and that note now appears only when a step really runs long. The shimmer is one steady loop with no jump at its start or its end, Try again on a failed run keeps the queue on screen while the new run starts, the edge between the queue and the player bar is one full-width line, grey for what is left to play and blue for what is played, and a cancelled run no longer shows an X at its start as well as its end. The folded queue's title is body size in the page's ink, and its ring is as tall as the words. Swiping the player bar to change track fades the one you leave out as the next fades in, in both directions.",
  },
  {
    version: "0.21",
    date: "2026-11-04",
    description:
      "A podcast's page and its Library card open the same menu, and Library, Downloads and Favorites offer the same actions in one order. Downloads opens a row's menu with a long press and removes a download with a swipe, after asking.",
  },
  {
    version: "0.20",
    date: "2026-11-04",
    description:
      "A heart beside Play on a podcast's page adds it to Favorites, and every podcast menu in the Library, Favorites, Downloads and the queue has Add to favorites and Remove from favorites. Play on a podcast's page no longer flashes when you switch tabs. Listen now on a podcast being made, a regeneration too, plays it whole and keeps playing while the rest is written: its timer shows the length it will run, and a jump past what is written so far waits there until it is. On a phone the player bar's sideways swipe runs to the screen's edge and the bar no longer flashes grey while you swipe it. On a computer, the open player has the speed between its ten-second buttons, and the Podcast queue in the side column shimmers while a podcast is being made. The three dots on a podcast card or a queued row show only under a mouse, never on a phone, whatever that phone reports about its screen.",
  },
  {
    version: "0.19.1",
    date: "2026-11-04",
    description:
      "A podcast played again after a pause starts two seconds back, so the first words are not lost while your headphones or speaker wake up.",
  },
  {
    version: "0.19",
    date: "2026-11-03",
    description:
      "A profile button at the top right opens your profile page, and Settings is regrouped. Play opens the player in place, played podcasts leave the queue, the playing row can be dragged, and one speed screen serves the player and Settings. Cards show a grey download mark, Saved is called Favorites, and More options on Create is a closed accordion. Swipes on the player and on sheets, and dragging the seek line, make no sound, and the player bar's sideways swipe shows the podcast it switches to. In Up next any row can go above the playing one, rows glide as the list changes, a swipe to remove works on phones, and a podcast you remove is not suggested again.",
  },
  {
    version: "0.18",
    date: "2026-11-02",
    description:
      "Every podcast player has a ⋮ menu with Save, a speed screen and a Saved page. A Hue slider turns a style's colours, covers recolour with the style, and a page slides in from the side of the tab you came from. Pages open faster, offline changes wait and sync on their own, and the voice list says when you are offline.",
  },
  {
    version: "0.17",
    date: "2026-11-01",
    description:
      "Settings has Downloads, Notifications (Daily, Weekly and Podcast ready) and a Style select with a Halloween look. The Library groups by month, edits made offline are kept and sent when you are back, and play, pause, skip and speed are felt even with Sounds off.",
  },
  {
    version: "0.16",
    date: "2026-10-31",
    description:
      "A long press on a Library card opens its menu, the tab pill slides between tabs and a cover flies in and out. The Expressive style and haptic cues arrive, a tada plays when a podcast is ready, and you can hear a voice from its list. The queue keeps played items, and the hour select opens as a wheel on a phone.",
  },
  {
    version: "0.15",
    date: "2026-10-30",
    description:
      "Only the person who started a run can cancel it, covers are drawn when first asked for, and warnings use an orange. The owner gets a command center at /admin with Health, Costs and an Experiments page that switches unfinished features on and off.",
  },
  {
    version: "0.14",
    date: "2026-10-29",
    description:
      "The app says podcast where it said briefing. A podcast queue sits above the bottom bar, a podcast's More menu offers Download and Add to queue, and a day's Catch ups are one album. Each podcast takes three regenerations, and Settings offers to switch the schedule's time zone when your device is in another one.",
  },
  {
    version: "0.13",
    date: "2026-10-28",
    description:
      "Settings has a Health page and Analytics. A new version of the app loads by itself instead of asking for a reload, and Regenerate and Catch up share one run card and a length to choose.",
  },
  {
    version: "0.12",
    date: "2026-10-27",
    description:
      "Speed is kept per episode with an offer to make it the default, the next episode plays on its own, and Up next suggests what plays when nothing is queued. A podcast's profile is a card with art, and the Daily and Weekly can each be switched off.",
  },
  {
    version: "0.11.1",
    date: "2026-10-26",
    description:
      "Episodes reach the length asked, a category's sources filter by tabs, and Settings pages show a breadcrumb. Audio files are smaller, none loads until you press Play, a deleted episode leaves every page at once, and the Costs page answers within seconds.",
  },
  {
    version: "0.11",
    date: "2026-10-25",
    description:
      "Preferences has a Structure view where you edit what each block of a podcast says. A new episode shows a card with the time left and plain failures, and a Singularity cover fills in when one is missing. Topics are called categories, and the Costs page gets stat pills.",
  },
  {
    version: "0.10",
    date: "2026-10-24",
    description:
      "The passphrase is gone. Catch up writes an episode of what you missed, share links open the app's own page, and queue gestures and phone sheets arrive. Story rows are calmer and say when a page was made, and Costs counts what Anthropic billed.",
  },
  {
    version: "0.9.1",
    date: "2026-10-23",
    description:
      "Costs is one card with its range and breakdown at the top, and Settings lists share one left edge with roomier cards. A story's publisher sits above its headline and its summary is one shade lighter, so the headline leads. The cover is larger on a phone, the player's side buttons share one outline style, New episode in the side rail no longer looks selected, and with reduced motion on, things fade in place instead of vanishing.",
  },
  {
    version: "0.9",
    date: "2026-10-22",
    description:
      "Software Engineering is a fourth topic with its own section, visits are counted without cookies, shared links say they were shared, and Settings has a Privacy page. Settings rows say their value at the end, podcast topics are listed by name, and cards and what they hold share one rounded shape.",
  },
  {
    version: "0.8",
    date: "2026-10-21",
    description:
      "Play works offline for what you downloaded, the Library has a menu sheet on every card, Settings is in cards, search and chips are shared across pages, Up next is a tab in the player, and every icon is the Phosphor set.",
  },
  {
    version: "0.7",
    date: "2026-10-21",
    description:
      "A play queue with Up next, downloads for offline listening, one voice pair for every podcast and a Settings page grouped into cards.",
  },
  {
    version: "0.6",
    date: "2026-10-20",
    description:
      "Sources know their type and have a star rating. Each kind of story and each topic can count for more or less, so the briefing leans toward what you read.",
  },
  {
    version: "0.5",
    date: "2026-10-16",
    description:
      "A brighter look with a colour scheme for every month's covers, one AI model to choose, a launch screen and an app you can install.",
  },
  {
    version: "0.4",
    date: "2026-10-13",
    description:
      "New episode on request, a Library you can search, and Regenerate and Delete for any briefing or episode.",
  },
  {
    version: "0.3",
    date: "2026-10-10",
    description:
      "Settings that save themselves: your own topics and sources, a time zone, and separate Daily and Weekly podcasts.",
  },
  {
    version: "0.2",
    date: "2026-10-08",
    description:
      "Singularity gets its name and its voice: every briefing can be played as a podcast, story by story, with a player and a transcript.",
  },
  {
    version: "0.1",
    date: "2026-10-06",
    description:
      "The first briefing: stories gathered from chosen outlets, judged and written up every second day, and published to a private reader.",
  },
];

/** The newest version, which is the app's. */
export const APP_VERSION = CHANGELOG[0]?.version ?? "0.1";

const DAY = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** "21 October 2026" for a YYYY-MM-DD day. */
export function releaseDay(date: string): string {
  return DAY.format(new Date(`${date}T12:00:00Z`));
}
