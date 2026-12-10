# 深蓝智研本地智能体

服务只监听 \`127.0.0.1:17841\`。它验证历史情报指纹和 SimBank 正式发布清单，从本机读取证据。配对文件由服务生成，受 Git 忽略，使用权限 0600。配对值只授权本机回环请求。模型凭据只由服务进程从环境读取。

从主工程根目录启动：

    node scripts/agent/server.cjs --kb "$SIMBANK_FINAL" --dataset-sha256 "$HISTORICAL_SHA256"

服务退出或 Mac 重启后，使用同一条命令手动启动。当前没有系统自动启动项。公共同步检出可使用合成初始化独立运行，无需本地服务。

本地历史流程可以通过启动参数 `--dictionary-assets "$DICTIONARY_ASSETS"` 启用六套专业字典。`DICTIONARY_ASSETS` 指向独立归档根目录，内有 `ASSET_MANIFEST.json`，来源备份目录不可用作运行路径。可在智能体服务关闭时独立查询：

    node scripts/dictionaries/historical.cjs --assets "$DICTIONARY_ASSETS" --dictionary enterprise-parks --exact "$ENTITY_NAME"
    node scripts/dictionaries/historical.cjs --assets "$DICTIONARY_ASSETS" --dataset-sha256 "$HISTORICAL_SHA256" --intel-id "$INTEL_ID"

首次使用某套字典时校验冻结版本与指纹，再建立内存索引。资产修复后需重新启动进程或重新运行查询。结果为历史参考，包含候选、原记录序号、版本及匹配依据。短简称、重名及归属冲突需要复核。来源域名识别采用确切主机名，仅供本地查看。情报和商机预处理在进程内保留字典参考，模型消息、正式产品匹配输入、复核状态及小程序响应继续使用现有契约。查询可能显示私有档案数据，仅在本机使用。

小程序只在配对文件的 `native` 标记为 true 时请求回环地址。微信开发者工具 2.02.2611301 RC 可在未跟踪的项目私有设置中将 `setting.urlCheck` 设为 false，仅供当前 Mac 模拟器调试。恢复此前的私有设置和配对文件即可关闭。服务端到上游仍使用默认 HTTPS 证书校验。进入问深蓝会通过本地授权会话执行一次已校验的知识检索，且不会调用模型。

真实模型验收限于 Owner 确认的两条情报、问题及知识摘录。确认后，将对应清单放在被忽略的 `tmp/agent-live/acceptance.json`（目录 0700、文件 0600），仅在本地服务环境设置 `DEEPBLUE_AGENT_MODEL_APPROVED=qwen-plus-cn`、`DASHSCOPE_API_KEY` 和获批清单的 `DEEPBLUE_AGENT_ACCEPTANCE_SHA256`。若使用本地环境文件，先确认它受 Git 忽略且权限为 0600，仅对 Node 服务传入。清单的激活记录防止重启后重置同一轮调用预算。

请求使用北京区 qwen-plus 非思考模式，关闭联网搜索与自动重试。完整消息限制为 7000 UTF-8 字节。问答及商机提取输出上限分别为 650 和 600 token。服务端记录上游使用量，仅含调用类型和计数。每轮最多 5 次。超过估算的单次 7200 输入 token、缺少用量或在途取消时关闭本轮后续模型调用。超时可能产生已处理部分的费用。补测需要另行授权。

发起请求、增量读取和确认线索都携带同一会话的复核版本。剔除触发取消，并作废仍未确认的旧结果。确认线索与采纳待办都只在运行期间有效。已有线索优先按源情报定位，不再次生成。正式匹配结果保留产品、规则及证据引用。政策类等可产生无产品的待核建议。实际模型结果尚需验收。

在微信开发者工具里长按「我的设置」标题可打开独立的运营演示入口。这是本地复核开关。
