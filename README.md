**English** · [简体中文](README.zh-CN.md)

<p align="left">
  <img src="docs/assets/readme/readme-hero-en.png" width="675" height="83" alt="DeepBlue Intelligence | AI-powered Intelligence &amp; Opportunity Assistant for Technology Banking (smiling dolphin mascot)">
</p>

<p align="left">
  <img src="docs/assets/readme/readme-badges.png" width="832" height="50" alt="Node.js 24, Evidence-Grounded RAG, Deterministic Feed Ranking, Rule-Based Product Matching, SQLite · Event Replay, Technology Banking, 7 Domain Dictionaries, Human-in-the-Loop">
</p>

**From technology-sector insight to business opportunities, DeepBlue helps banks put valuable intelligence to work in technology finance.**

In technology banking, a company’s potential and financing needs often emerge before they show up in its financial statements. The signals are in milestones like commercializing research, achieving technical breakthroughs, raising equity, winning orders and expanding capacity. Banking teams need to sift through large volumes of information to spot promising segments, identify potential clients, build relationships across innovation ecosystems, learn from peer banks and turn research into business opportunities.

DeepBlue Intelligence is a mobile AI agent for technology banking teams. It covers policy, peer-bank activity and industry developments, with personalized feeds, specialist briefs and in-depth research Q&A for head office leaders, industry analysts and front-line relationship teams. It combines a technology finance knowledge base with deterministic business rules to identify operating signals and potential service needs, match them with financial products and non-financial services, and produce opportunities with supporting facts, applicable conditions and suggested next steps. Teams can add an opportunity to their follow-up list in one click, connecting **intelligence gathering → professional analysis → opportunity discovery → relationship follow-up**.

<p align="center">
  <a href="docs/assets/readme/product/welcome-and-intelligence.png"><img src="docs/assets/readme/product/welcome-and-intelligence.png" width="70%" alt="DeepBlue welcome screen with role selection alongside the intelligence feed and daily brief"></a>
</p>

*Welcome screen and intelligence feed from the WeChat Mini Program. The nickname is anonymized.*

## Why DeepBlue

- Policy, industry and peer-bank updates are spread across many sources. Screening them consistently takes time.
- A news report describes an event. Its implications for a banking team usually require further work.
- Head-office leaders, analysts and relationship managers work from the same events and need different kinds of judgment.
- Insights can get lost between reading, expert consultation, opportunity discovery and follow-up.

| Role | What they look for |
| --- | --- |
| Head Office Management | Policy direction, industry priorities, peer competition, technology banking strategy and resource allocation |
| Research Analysts | Policy coverage and conditions, technology value chains, commercialization, peer-bank product mechanisms and cases |
| Relationship Managers & Business Development Teams | Operating signals, prospective customers and channels, funding and non-financial service needs, product fit and follow-up tasks |

The three roles share the same intelligence base. Role, locality, industry and park preferences shape the feed, and the brief offers role-specific perspectives.

## Workflow overview

<p align="center">
  <a href="docs/assets/readme/deepblue-workflow-en.png"><img src="docs/assets/readme/deepblue-workflow-en.png" width="100%" alt="DeepBlue workflow: intelligence production and feed ranking, Q&A research, opportunity follow-up and engineering controls"></a>
</p>

## 01 Getting started and setting preferences

Choose a role on the welcome screen. In My Settings, select a city, district and relevant industrial parks, then follow **up to five of 19 core industries**. DeepBlue uses these preferences to prioritize the feed. The brief can be viewed from different roles’ perspectives.

<p align="center">
  <a href="docs/assets/readme/product/personalized-workspace.png"><img src="docs/assets/readme/product/personalized-workspace.png" width="100%" alt="Three real screens showing My Settings, industry selection and industrial park selection"></a>
</p>

*My Settings, industry selection and industrial park selection, from left to right. My Settings also gives access to recent reading and favorites.*

## 02 Reading personalized intelligence

Browse the latest items, major news, policy, peer banks, industry and featured topics. Use the featured-topic menu to follow an area, or open an item to inspect its original title, sources, date, article text and Markdown tables. Wide tables support horizontal scrolling.

The feed ranks stories using role, location and industry preferences, verified dictionary matches and other signals. [See the ranking model and how it uses the dictionaries](#personalized-feed-ranking).

DeepBlue organizes reported facts around banking questions and displays AI analysis in a separate card. A peer-bank story can help compare how products work and whom they serve. A policy story can help assess a potential service opportunity by looking at project eligibility, the company’s position in the supply chain, acceptance milestones and actual payments.

<p align="center">
  <a href="docs/assets/readme/product/professional-intelligence-analysis.png"><img src="docs/assets/readme/product/professional-intelligence-analysis.png" width="70%" alt="Two different intelligence stories showing a peer-bank product table and a separate AI analysis card"></a>
</p>

*The left screen shows a peer-bank story. The right screen uses another policy story’s real interface for an edited business case and retains the app’s “AI analysis · for reference only” label.*

## 03 Reading the Daily Technology Banking Brief

Choose a role, read the highlights and the policy, peer-bank and industry syntheses, then open the selected source stories. Each perspective organizes the same material around a different set of research priorities.

<p align="center">
  <a href="docs/assets/readme/product/daily-brief-and-sources.png"><img src="docs/assets/readme/product/daily-brief-and-sources.png" width="100%" alt="Three real screens showing a brief overview, research syntheses and the selected peer-bank stories"></a>
</p>

*The historical issue dated July 20, 2026 covered 236 items: 48 policy, 16 peer-bank and 172 industry stories. The right screen shows the issue’s selected peer-bank stories.*

## 04 Ask DeepBlue: research and banking questions

Start with a question or quote an intelligence item and follow up about the same event. Standard mode suits focused questions. Deep mode can explore policy conditions, industry context and service options together. DeepBlue streams the answer as it is generated and keeps the sensitive-input reminder visible.

### Case study · Where could banking services help entrepreneurs in Lingang?

The user quotes an intelligence item about Lingang’s OPC policy for one-person businesses and asks where a bank could help. Industrial parks and incubators can help banks reach groups of technology entrepreneurs. Banks can start by assessing operating-account, payment and policy-advisory needs. They can evaluate financing based on the business entity, stage of commercialization, use of funds and independent repayment capacity.

<p align="center">
  <a href="docs/assets/readme/product/ask-deepblue-research.png"><img src="docs/assets/readme/product/ask-deepblue-research.png" width="100%" alt="Ask DeepBlue start screen, a streamed answer to a question about Lingang’s OPC policy, and the policy terms table"></a>
</p>

*Edited banking case shown in the real interface. The original question, quoted story and policy table are retained.*

## 05 Professional knowledge and reference materials

DeepBlue connects to the independent SimBank knowledge base through a read-only adapter. It searches using both the quoted story’s subject and the user’s specific business question, then prioritizes facts and applicable conditions within a bounded context. The app tracks knowledge entities, passages and source relationships, and groups the materials sent to the model in a collapsible reference panel.

<p align="center">
  <a href="docs/assets/readme/product/banking-analysis-and-knowledge.png"><img src="docs/assets/readme/product/banking-analysis-and-knowledge.png" width="70%" alt="Banking assessment and a grouped reference panel with verified news sources, a public policy document and simulated bank materials"></a>
</p>

*Edited banking case shown in the real interface. The right-hand panel contains two verifiable news reports, one public policy document and three simulated bank materials assembled for this case.*

See the original [China.com republication](https://news.china.com/socialgd/10000169/20260717/49617748.html), [Xinmin Evening News report](https://paper.xinmin.cn/html/xmwb/2026-06-03/3/239462.html) and [Lingang administrative committee policy](https://www.lingang.gov.cn/erroritem/2026-03-26/33C15782-22F4-7C16-B767-365C6D4EC692.pdf).

During live use, the panel shows the materials supplied to the model. To assess a claim, check the underlying texts and applicable conditions to determine which sources support it. Some knowledge entries with the same title can still appear more than once.

## 06 Discovering business opportunities

Start from a story detail or from an Ask DeepBlue answer. AI extracts operating signals from eligible source material, and the system verifies their factual basis. If the signals support formal assessment, SimBank uses deterministic rules to match and group candidates. AI then brings the facts and matching results together in suggestions that staff can adopt, edit or dismiss.

<p align="center">
  <a href="docs/assets/readme/product/opportunity-to-action.png"><img src="docs/assets/readme/product/opportunity-to-action.png" width="70%" alt="Real marketing opportunities screen alongside an explicitly labeled illustration of two synthetic follow-up tasks"></a>
</p>

*The left screen shows actual opportunities. The right screen illustrates the follow-up workspace with two synthetic tasks.*

The Whale card is based on a reported **US$40 million Series C3 round**. The report puts cumulative Series C financing above **US$100 million**. The card lists lending linked to external equity investment and cash management with account permissions as directions to assess. Follow-up starts by checking customer interest and the actual funding gap. Staff then verify receipt of funds against bank statements, review restrictions and assess independent repayment capacity. Staff still need to verify demand, eligibility and approval for each matched candidate. The robotics case identifies the insurance collaboration as **consultation with a partner organization**.

## 07 Turning a lead into a human-owned task

Adopting an opportunity can create a follow-up task. Staff can also create tasks, edit the target, next steps and due date, and then complete or delete them. When a task points to a source story, staff can return to it to check the facts behind the next action. The two synthetic tasks above illustrate how to write verifiable follow-up actions.

## 08 Returning to the research

“This Week’s Reading” includes currently valid stories first opened in the **last seven days**. Favorites retain all valid saved stories. Both lists lead back to a story’s details and are accessible from My Settings. Together with saved preferences, they support a continuous cycle of **reading → research → opportunity → action → follow-up**.

## Personalized feed ranking

<p align="center">
  <a href="docs/assets/readme/deepblue-recommendation-en.png"><img src="docs/assets/readme/deepblue-recommendation-en.png" width="100%" alt="Personalized feed ranking: candidate selection, seven dictionaries, scoring function and role weight matrix"></a>
</p>

## Engineering

- **Turn reporting into professional inputs.** Check sources and relevance first, then extract facts, write cards and apply quality checks for policy, peer-bank and industry intelligence. Preserve sources, dates, actor roles and important conditions. Deduplication follows the underlying event, while distinctions such as announcement versus receipt of funds and technical validation versus production stay visible.
- **Separate knowledge, assessment and decisions.** A read-only adapter uses the independent knowledge base’s Python search and matching tools, while Node.js orchestrates evidence and model workflows. Retrieval helps explain the context. Deterministic rules govern formal candidates and grouping. AI suggests actions and checks for a person to evaluate.
- **Keep the mobile workflow stateful.** The native WeChat Mini Program uses JavaScript, WXML and WXSS. Node.js handles streaming responses, identity and sessions, and usage and cost limits. SQLite stores business events for preferences, reading, favorites, opportunities and tasks. Human review, synthetic fixtures, offline regression and representative banking cases cover key paths.

| Directory | Responsibility |
| --- | --- |
| `miniprogram/` | Native WeChat interface, preferences, intelligence ranking and business interactions |
| `scripts/agent/` | Node.js service, evidence assembly, streamed Q&A, opportunities, sessions and business persistence |
| `scripts/simbank/` | Read-only knowledge adapter and Python search, matching and grouping calls |
| `server/crawl-recovery/` | Intelligence screening, card generation, quality checks, deduplication and briefs |
| `tests/` | Synthetic fixtures, isolated regression, workflow tests and representative financial cases |

## Running the project

**Authorized private WeChat experience.** The authorized WeChat preview connects to a deployed cloud service for intelligence, briefs, live Q&A and opportunity discovery, reading and favorites, and follow-up tasks. The real screenshots come from this environment. Captions identify edited case-study screens and the illustrative follow-up tasks.

**Synthetic repository demo.** Use **Node.js 24** and WeChat DevTools. In a separate clean checkout, initialize the fixtures once from the repository root. Import that root into WeChat DevTools and run an ordinary simulator build.

```sh
node scripts/prepare-history-preview.cjs --synthetic
```

The fixtures let you explore the feed, briefs, settings and interface workflows. Live model answers and professional matching use an authorized runtime. The repository also provides offline checks with no npm installation step:

```sh
node --test tests/miniprogram-offline/*.test.cjs
node tests/crawl-workflow/run-offline.cjs
```

These entry points were checked against the repository. Full verification in an independent clean checkout remains a pre-release task.

## Scope and limitations

Shanghai Technology Bank (Simulated) is fictional. Historical intelligence is kept separate from newly collected data. Automated collection and scheduled briefs are currently off. Live manual collection and generation of a new daily brief still require dedicated end-to-end verification. Knowledge retrieval and model outputs support human judgment. The private runtime and the synthetic demo have different authorization scopes. The commercial knowledge base, private data and live credentials are excluded from distribution. The owner will decide the license and which materials can be made public. The repository is currently private for review.
