# Tech-Finance-Intelligence-Agent

深蓝智研 · 科创金融资讯与商机助手

## 项目简介

面向银行科技金融业务场景的 AI 情报工作流项目。

项目旨在将政策研究、同业银行研究、科技产业分析与金融业务启示相结合，探索具有专业判断、证据关联和人工复核机制的智能情报产品。

计划建设范围包括：

- 科技金融专业情报筛选与分析
- Daily Brief 多角色简报
- 科技金融商机判断与行动建议
- AI 工作流质量控制及离线测试

## 项目状态

当前处于独立工程初始化及资产精选迁移阶段。

本仓已包含 R1 核心科技金融情报、R3 多角色 Daily Brief、R4 商机判断与行动任务，以及人工情报复核和简报局部更新的离线工作流，均使用合成样例通过离线测试。

原生微信小程序从主工程读取本地初始化的数据模块。全新检出后，在工程根目录运行一次 `node scripts/prepare-history-preview.cjs --synthetic`，即可使用公开合成样例。已有私有历史数据的主工程可直接打开和编译。历史数据模块由离线转换程序生成并被 Git 忽略。实时工作流接线及模型金融内容质量验收待完成。

历史模式的区园选项来自独立归档的 2026-08-14 字典。初次准备私有模拟器时运行 `node scripts/prepare-city-parks.cjs <Recovered-Assets 目录>`。输出 `local-city-parks.simulator.json` 在小程序源码目录之外并受 Git 忽略。在微信开发者工具 AppService 控制台用 `wx.setStorageSync('deepblue:city-parks:2026-08-14', 投影对象)` 导入该 JSON 对象，再普通编译。日常打开无需再次导入。清理模拟器数据后可用现有投影再次导入。公开合成模式无需字典，设置页无需 Agent 服务。

可在「我的」从 19 个核心行业中选择最多 5 个关注行业。情报首页按重要性、关注行业、角色、地域及数据集时效排序。偏好仅在本次运行中有效，历史简报保留原统计和来源顺序。

历史数据可通过独立的 Git 忽略模块补充原文链接、企业、区园信息和历史字典标签。档案中的重点产业权重在现有推荐评分上追加单条最高权重，独立产业热点沿用档案的热点排除标记。私有补充使用初始化器的 \`--enrich\` 模式，需提供三份导出文件及其 SHA-256 和已有历史模块的 SHA-256。该模式只生成补充模块。

本地营销页可展示绑定历史数据版本的 SimBank 待核线索，并将其采纳为本次运行内的核实待办。私有投影与历史数据分别受 Git 忽略，合成初始化会准备空营销模块。历史匹配属于事后研判，采纳只记录人工核实安排。

营销工作台可查看有来源依据且获准展示的历史建议和历史处理状态。原建议、SimBank 匹配与人工跟进分开记录。同一经营事件的已确认重复建议共享一次采纳。手工待办和人工跟进仅保留在当前会话。历史建议由 \`scripts/prepare-legacy-marketing.cjs\` 依据带指纹的档案及准入决定生成到 Git 忽略的本地模块。

人工情报复核可从「我的」或情报详情打开。剔除会暂停相关简报分类、停用营销线索，并保留已采纳待办及来源失效标记。复核仅在本次运行内有效，原始数据和简报统计保留。

后续演示将使用经审查的公开资料或合成样例，不连接真实银行生产系统。

## Overview

An AI intelligence workflow project for technology finance and banking, focusing on policy research, peer banking practices, industry intelligence, and business opportunity identification.

The planned workflow emphasizes evidence-grounded analysis, human review, and reproducible offline testing.

## Development Status

This repository includes the R1 financial intelligence workflow, the R3 multi-role Daily Brief, R4 opportunity assessment and follow-up tasks, and human intelligence review with partial brief updates. These workflows have passed offline tests using synthetic fixtures.

The native WeChat Mini Program loads a locally initialized dataset in the main project. On a fresh checkout, run `node scripts/prepare-history-preview.cjs --synthetic` once to initialize the public fixtures. The main project compiles directly once a dataset is initialized. A separate initializer mode converts private historical exports to the Git-ignored dataset. Live workflow integration and model content quality evaluation are pending.

The intelligence feed ranks matching items by importance, up to five interests selected from 19 core industries, business role, city, and recency within the dataset. Preferences last for the current session. Historical briefs retain their original totals and source order.

A separate Git-ignored module restores source links, company and locality metadata, and historical dictionary matches. In historical mode, the local simulator reads district and park options from a separately imported private archive projection outside the package. The feed applies the highest matching archived priority weight per item. Featured industry topics apply their own archive exclusion flag. The initializer's \`--enrich\` mode takes the three exports and their SHA-256 fingerprints, plus the existing historical module's SHA-256. It writes only the enrichment module.

Local marketing shows SimBank matches pending verification when a private projection matches the historical dataset version. Adopting a lead creates a session-only verification task. The public initializer supplies an empty marketing module alongside the synthetic dataset. Historical matches are retrospective assessments.

The marketing workspace can show source-backed, admitted historical advice and archive dispositions. Historical advice, SimBank matches, and manual follow-up are stored separately. Confirmed variants of the same opportunity share one adoption. Manual tasks and edits last for the current session. The legacy initializer requires fingerprinted archive and admission inputs and writes a Git-ignored local module.

Open local intelligence review from Profile or an intelligence detail. Rejection hides affected brief categories and marketing leads, and flags adopted tasks for renewed verification. Reviews last for the current session and preserve the original data and brief totals.

The planned demonstration does not connect to real banking production systems.
