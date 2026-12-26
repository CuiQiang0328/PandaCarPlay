/**
 * 一次性建表脚本（可选，用阿里云表格存储控制台手工建表也行）
 *
 * 本地运行：
 *   npm install
 *   OTS_ENDPOINT=https://xxx.cn-hangzhou.ots.aliyuncs.com \
 *   OTS_INSTANCE=xxx OTS_AK=xxx OTS_SK=xxx node init_tables.js
 *
 * 建出来的两张表：
 *   codes    主键 code(STRING)                       属性 seats / expires_at / status / note / created_at
 *   devices  主键 code(STRING) + deviceId(STRING)    属性 activated_at / last_seen / build_tag / used_seconds
 */

'use strict';

const TableStore = require('tablestore');

const TAB_CODES = process.env.TS_TABLE_CODES || 'codes';
const TAB_DEVICES = process.env.TS_TABLE_DEVICES || 'devices';

const client = new TableStore.Client({
  accessKeyId: process.env.OTS_AK,
  secretAccessKey: process.env.OTS_SK,
  endpoint: process.env.OTS_ENDPOINT,
  instancename: process.env.OTS_INSTANCE,
  maxRetries: 20,
});

async function exists(name) {
  const res = await client.listTable({});
  return ((res && res.tableNames) || []).includes(name);
}

async function ensure(name, primaryKey) {
  if (await exists(name)) {
    console.log(`表 ${name} 已存在，跳过`);
    return;
  }
  await client.createTable({
    tableMeta: { tableName: name, primaryKey },
    reservedThroughput: { capacityUnit: { read: 0, write: 0 } },
    tableOptions: { timeToLive: -1, maxVersions: 1 },
  });
  console.log(`表 ${name} 创建成功`);
}

(async () => {
  for (const k of ['OTS_ENDPOINT', 'OTS_INSTANCE', 'OTS_AK', 'OTS_SK']) {
    if (!process.env[k]) throw new Error(`缺少环境变量 ${k}`);
  }
  await ensure(TAB_CODES, [{ name: 'code', type: TableStore.PrimaryKeyType.STRING }]);
  await ensure(TAB_DEVICES, [
    { name: 'code', type: TableStore.PrimaryKeyType.STRING },
    { name: 'deviceId', type: TableStore.PrimaryKeyType.STRING },
  ]);
  console.log('建表完成');
})().catch((e) => {
  console.error('建表失败：', (e && e.message) || e);
  process.exit(1);
});
