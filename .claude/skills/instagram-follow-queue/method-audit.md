# Which way to follow Instagram accounts: adversarial audit

Checked on 25 December 2026. Each method was judged on what happens when it goes wrong, not on whether a demo works.

**Verdict: let the agent find, check and queue the accounts, and let the person tap Follow.** Of the methods compared, only this one needs no Instagram login, works on any phone without a computer, and leaves no automated follow for Instagram to act against. The price is three taps per account: open, follow, mark.

A skill is enough. A new MCP server would only be needed for an agent that does the tapping, and that is the part that failed the audit.

## The alternatives

| Method | What breaks it | Verdict |
|---|---|---|
| Official Instagram API | No follow action turned up in summaries of Meta's reference and 2026 changelog [1][2] | None found |
| Unofficial API library (`instagrapi`) | Wants the account's username and password. Its own README calls this kind of automation "fragile in production" [3] | Reject |
| Cloud browser with a saved login | Another company holds a signed-in Instagram session, used from an unfamiliar place. Still an automated follow | Reject |
| Claude in the user's own desktop Chrome | Least bad of the automated ways: usual device, usual login, and the user can watch. Still an automated follow, and needs a computer | Reject |
| Phone driven from a computer (`mobile-mcp`) | Gives the agent the whole phone: see below | Reject. Reasonable for testing apps on a spare phone |
| Android app using the Accessibility permission | Needs no computer, but an unofficial app can then read and operate other apps, which can include banking | Reject |
| iPhone shortcuts | Shortcuts can't tap inside other apps, and a developer found no public way to do it [4] | No way found |

### Why handing over the phone fails

- **Reach.** `@mobilenext/mobile-mcp` 1.0.24, one of the most recently updated phone-control packages found, defines 36 phone tools. They include installing and uninstalling apps, clearing an Android app's data, reading the clipboard, recording the screen and reading device logs. Following an account needs a single tap.
- **Hijacking.** Bios, captions and comments are written by strangers, and an agent reading the screen reads them too. Researchers have redirected phone agents with text planted in ordinary user content such as a review [5]. On a personal phone, the same agent can reach messages and login codes.
- **Analytics.** Unless `DO_NOT_TRACK=1` or `MOBILEMCP_DISABLE_TELEMETRY` is set, the package sends tool names, timings, platform and a hashed machine ID to PostHog, and one tracking-pixel request to Scarf. Its `get_more_tools` tool also sends the agent's own description of its goal. No screen content was seen in that code.

## What an engagement agent can automate officially

Meta's API covers publishing, moderating comments, and insights for professional accounts. Since April 2026 it can also like posts and comments, with the `instagram_manage_engagement` permission [1][6]. Build those parts on the API and keep following as a human step.

## Attacks on the chosen design

An independent reviewer attacked three versions in turn, and each attack changed the design:

1. The first queued accounts nobody had named, and could record a follow for a profile that was never opened.
2. The second could lose pasted names, let a phone that hadn't caught up overwrite newer entries, and opened the next profile by accident in 17 of 180 double taps on "Followed".
3. The third opened none in the same 180 double taps. But opening many profiles before marking them got past the daily limit, and adding one name could cut the same word out of another line.

This is the fourth version. The reviewer hasn't examined it, but their scripts were run on it again. In 109 random runs with a bad connection and a second phone, nothing was queued without a yes and no typed text was lost. None of the 180 double taps opened the next profile, and the limit held.

| Attack or failure | Defence |
|---|---|
| Link that only looks like Instagram (`instagram.com.evil.com`, `instagram.com@evil.com`) | Exact host list. Links are rebuilt from the checked username, never reused |
| Links to posts, highlights or invitations | Refused, unless what follows the username is a known profile tab |
| Look-alike letters (Cyrillic "а") and cut-off names | Refused, with the reason shown |
| Messages, tables and copied lists turning stray words into accounts | Only @names and links are added directly. For a bare word, the person is asked. It starts with a tick only if it is lowercase and nothing else speaks against it |
| An @name that belongs to TikTok, X or another app | Asked about, without a tick, if the app is named beside it or in the heading above |
| Recording a follow that never happened | Followed, Requested and Not found work only after that profile was opened from the page |
| Double taps, or a tap landing on something that just moved | Every tap is ignored while a change is being saved, and for 0.7 seconds after anything on the page moves |
| Reload, lost connection or full queue while adding | A name leaves the box only once the database has it. The rest of the text stays in the box |
| A phone that hasn't caught up overwriting newer entries | Every change to an account, including Undo, first reads the saved entry again and stops if it differs from what the page showed. The limit and the pause are saved separately |
| Going past the limit | It counts any 24 hours, not calendar days. Profiles that were opened but not marked yet count too |
| Tampered list adding scripts or foreign links | Every saved field is checked, and text is never treated as markup |
| Someone the page is shared with reading or changing the list | The database rule allows only the owner. Checked on the live page |

`tests/` has at least one test for every row except the last, and checks 20,000 random pastes. To see whether the tests would notice a fault, 111 single checks and messages were taken out of the code, one at a time, and a test failed for each. Run the tests from this folder with `node --test tests/*.test.js`.

## What it can't prevent

- **A convincing fake.** The agent looks for the username on the owner's own site and the page shows when that failed, but the person still has to look before tapping Follow.
- **A wrong answer.** The page can't see Instagram, so reports say "marked as followed".
- **Two changes to the same account at once.** The database has no "save only if unchanged", so whichever save arrives last wins. That matters if another phone changes an account while this phone's save is on its way, or if someone changes it again after a save got no answer.
- **A reload when the browser blocks the page's memory.** Text in the box that hasn't been added is then gone.

## Not verified

- Meta's policy pages could not be opened during this audit. That automated following breaks Instagram's terms comes from vendor blogs [7][8]. The verdict doesn't depend on the exact wording.
- No published figures were found for how often each method leads to a restriction, so this audit ranks risks and gives no odds.
- Nothing was tested on a real phone. Whether a profile link opens the Instagram app or a browser depends on the phone, so try one account first.

## Sources

Sources marked * were read through search summaries, not opened.

1. [Meta: User Likes reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/user-likes)*
2. [Meta: Instagram Platform changelog](https://developers.facebook.com/documentation/instagram-platform/changelog)*
3. [instagrapi on PyPI](https://pypi.org/project/instagrapi/), version 3.2.26
4. [Apple Developer Forums, thread 857176](https://developer.apple.com/forums/thread/857176)*
5. [MIRAGE: prompt injection against mobile agents through user content](https://arxiv.org/abs/2605.28116)*
6. [Meta: April 2026 API updates](https://developers.facebook.com/blog/post/2026/04/22/instagram-api-updates-for-partnerships-metrics-collaboration-and-engagement/)*
7. [Post2All: Should you let an AI agent log into your Instagram?](https://www.post2all.com/blog/ai-agent-instagram-login-safety)*
8. [Instagram terms of service on scraping, a vendor's guide](https://instagramscraperapi.com/blog/instagram-terms-of-service-scraping)*

The package findings come from reading the published code of [`@mobilenext/mobile-mcp`](https://www.npmjs.com/package/@mobilenext/mobile-mcp). It was not run.
