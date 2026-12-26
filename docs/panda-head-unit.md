# 熊猫车机（panda-driver）输出

实验性输出：CarWithin 直接把本机 CarPlay 画面送到熊猫车机的 App，并接收车机回传的触控。
协议来自 PandaPlay+ 1.3（`top.shareway.pandaplayplus.ios`）的静态分析，见文末“证据与待校准项”。

## 怎么用

1. iPhone 加入车机热点（「Wi-Fi 与网络」里保存该网络的名称与密码，做法与九号、春风一致）。
2. 「设置 → 当前输出」选择「熊猫车机」。
3. 「输出设置」填写车机 IP（通常是热点网关，如 `192.168.1.1`）。控制端口留空时按候选列表尝试。
4. 启动本机 CarPlay。日志里会出现 `熊猫车机：尝试 <ip>:<port>`、`握手完成`、`已开始发送画面`。
5. 触控在车机屏幕上完成，CarWithin 把点按转成 CarPlay 触摸；声音仍在 iPhone 或车机蓝牙。

## 已实现

- `Sources/TDSCarKitCore/PandaProtocol.swift`
  - 20 字节帧头：`magic / bodyLength / command / role / channel / headerXOR / payloadChecksum`
  - `PandaStreamDecoder`：半头、半体、粘包、超长体、校验失败
  - `PandaClientInfo`（车机侧 15 字段白名单）
  - `PandaWirelessConfiguration`（ssid/password/channel/security/addresses/port/deviceID/publicKey/sourceVersion）
  - `PandaTouchEvent`：`down/move/up/cancel`，单点 `x/y`、多点 `xs/ys`，像素转 0…1
  - `PandaPorts`：1024–65535，去重，最多 5 个候选
- `App/PandaOutput.swift`
  - 连接车机、端口逐个尝试、失败指数退避重连
  - `p2cHello`（带画面规格）→ `clientInfo` → 画面流
  - 处理 `c2pHello/c2pACK/takeScreen/releaseScreen/requestUI/forceKeyFrame/heartbeat/touch/nightMode/videoConfiguration`
  - 只发 H.264；非 H.264 时打一次日志并跳过
- 接入：`ReceiverConfiguration.pandaEnabled/pandaAddress/pandaPorts`、`HeadUnitOutput.panda`、输出设置页、`NativeReceiver` 起停与帧分发、触控回灌 `touches(source: "panda")`

## 未实现 / 待校准

| 项 | 状态 | 说明 |
|---|---|---|
| `magic`、命令字数值、字节序 | 占位 | 抓一次 `c2pHello` 即可全部定死；集中在 `PandaHeader.magic` 与 `PandaCommand` |
| 控制/视频是否分端口 | 未定 | 当前单连接、用 `channel` 区分；若车机分端口，改成两条 `NWConnection` 即可 |
| USB 有线（USB Device Mode + 7 个 loopback 监听） | 未实现 | iOS 无公开 API；PandaPlay 自己标注 `physical_usb_tested=false` |
| 二维码扫码 / 自动加入热点 | 未实现 | 现在沿用“手动加入热点”的既有流程；自动加入需要 `HotspotConfiguration` entitlement |
| 认证 / iAP2 v2 细节 | 未实现 | 源 App 用本地 MFiSAP 应答配合系统 CarPlay，CarWithin 已有自己的 MFi 通道，暂不搬迁 |
| 账号授权（pandaplus.shareway.top） | 不做 | 与连接无关的商业门禁 |

## 实测建议

1. 车机侧 `tcpdump -i any -s0 -w panda.pcap port <控制端口>`，同时 iPhone 侧 `log stream --predicate 'subsystem CONTAINS "panda"'`。
2. 先只验握手：日志出现 `握手完成` 即证明 magic / 命令字 / 校验三项对上。
3. 再验触控：车机点一下，日志应出现 `takeScreen` 或触控点；若坐标偏，调 `PandaTouchEvent.points(in:)` 的像素基准。
4. 最后验画面：确认车机接收的是 Annex-B（关键帧前带 SPS/PPS，CarWithin 的 `H264Surface` 已按此输出）。

## 证据与待校准项

- 字段与状态来自二进制 `__swift5_reflstr`（3 244 条反射串）与中文状态文案，字段名可靠、语义明确。
- 长度上限 16 MiB、候选端口 1024–65535/最多 5 个、`seven_fixed_ipv4_loopback_listeners` 等均有字符串实证。
- 端口具体值、帧头常量、校验算法、ClientInfo 具体取值仍需真机抓包。
- 本模块不包含任何 Apple MFi 材料或私钥。
