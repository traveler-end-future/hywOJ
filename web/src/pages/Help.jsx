import React from 'react';
import { Link } from 'react-router-dom';
import { Card, StatusTag } from '../components/Common.jsx';
import { useTheme } from '../theme/ThemeContext.jsx';

// 静态帮助页：只解释站内已有入口与状态含义，不请求任何接口。
const ENTRIES = [
  ['/problems', '题库', '按难度、标签、关键词筛选题目'],
  ['/lists', '题单', '按专题整理的题目清单'],
  ['/contests', '比赛', '七种赛制、实时榜单与 VP'],
  ['/submissions', '评测', '全部提交记录与状态筛选'],
  ['/ranking', '排名', '咕值与 Elo 排行榜'],
  ['/discuss', '讨论', '学术 / 题目 / 站务三个版块'],
  ['/tags', '标签', '标签库与颜色分组'],
  ['/teams', '团队', '组队做题与团队榜单'],
  ['/tickets', '工单', '问题反馈与处理进度'],
  ['/articles', '专栏', '题解、游记与题目详解'],
];

const STATUSES = [
  ['AC', '通过'],
  ['PC', '部分正确'],
  ['WA', '答案错误'],
  ['TLE', '时间超限'],
  ['MLE', '内存超限'],
  ['RE', '运行错误'],
  ['CE', '编译错误'],
  ['UKE', '未知错误'],
];

export default function Help() {
  const { preset, mode, presets } = useTheme();
  const presetLabel = presets?.[preset]?.meta?.label || '默认';
  const modeLabel = mode === 'light' ? '浅色' : mode === 'dark' ? '深色' : '跟随系统';

  return <div>
    <div className="page-head">
      <div>
        <h1>帮助</h1>
        <p className="muted">站内入口速查与状态说明。</p>
      </div>
    </div>

    <Card title="快速上手">
      <p className="muted" style={{ marginTop: 0 }}>
        左侧为全站导航，顶部为站内搜索、界面主题、通知、私信与账号菜单。
        图标栏可点击左上角的 <b>☰</b> 折叠，折叠状态会保存在本机浏览器中。
      </p>
      <div className="grid cols-2" style={{ marginTop: 14 }}>
        {ENTRIES.map(([to, name, desc]) => <div key={to} className="help-entry">
          <Link to={to}><b>{name}</b></Link>
          <div className="meta">{desc}</div>
        </div>)}
      </div>
    </Card>

    <Card title="评测状态">
      <div className="row wrap" style={{ gap: 10 }}>
        {STATUSES.map(([code, label]) => <span key={code} className="row" style={{ gap: 6 }}>
          <StatusTag value={code} /> <span className="meta">{label}</span>
        </span>)}
      </div>
    </Card>

    <Card title="界面主题" extra={<span className="meta">当前：{presetLabel} · {modeLabel}</span>}>
      <p className="muted" style={{ marginTop: 0 }}>
        顶部「主题」按钮可以在多套配色方案之间切换，并选择浅色、深色或跟随系统。
        选择会保存在本机浏览器，下次访问自动生效。
      </p>
    </Card>
  </div>;
}
