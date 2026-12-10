# 独立体验环境配置

仓库内的 systemd 和 Nginx 文件使用通用示例。实际运行值和凭据由部署环境提供，勿提交到 Git。现有独立环境可以在保留数据目录、凭据、权限组及内部端口的前提下使用这些配置项。

| 配置 | 用途 |
| --- | --- |
| `DEEPBLUE_CVM_ROOT` | 绝对部署根目录，示例为 `/srv/deepblue`。启动从其 `config` 和 `data` 子目录读取数据。替换根目录时，使用实际值同步填写 systemd 的工作目录、环境文件、日志及允许写入的目录。 |
| `DEEPBLUE_CVM_PORT` | 专用服务的回环监听端口，示例为 `17840`。与 Nginx 的 `proxy_pass` 和转发 `Host` 保持一致。本地开发服务的回环端口独立。 |
| `DEEPBLUE_SIMBANK_FINAL` | 受控 SimBank 知识库的 `FINAL` 指针绝对路径。示例缺省路径为部署根目录下的 `knowledge/FINAL`。服务使用实际只读权限组。 |
| `DEEPBLUE_MOBILE_ORIGIN` | 打包时提供已核准并在微信登记的 HTTPS 源，例如 `https://mobile.example.org`。只允许域名源，省略末尾斜线。Nginx 使用同一域名及实际证书。小程序构建后只向该源请求。 |
| `DEEPBLUE_MODEL_HOST`、`DEEPBLUE_MODEL_IPV4` | 仅启用付费能力时提供经授权的北京区专用模型主机名及对应的固定公网 IPv4。运行校验限制 HTTPS 路径、目标地址和 TLS 身份，并拒绝重定向。凭据继续由受保护的配置文件或 systemd credential 提供。 |

保持服务回环监听。systemd 示例保留默认拒绝的 IP 策略。如果已有批准的模型出站许可，通过私有 systemd 配置只允许对应的固定 `/32`，并沿用各付费功能自己的授权及账本。仅配置模型地址不会启用付费功能。

私有的限量验收仍由 `DEEPBLUE_CVM_LIVE` 启用，其值须与 `DEEPBLUE_ACCEPTANCE_BATCH_ID` 相同。另在受保护环境提供 `DEEPBLUE_ACCEPTANCE_PLAN_SHA256`、`DEEPBLUE_ACCEPTANCE_HISTORY_SHA256` 和 `DEEPBLUE_ACCEPTANCE_SIMBANK_SHA256`。原计划文件、确认、时限文件及数据库继续使用该批次目录和校验流程。正常 Owner 体验保持原独立授权机制。功能或证据核验仍按原脚本执行。
