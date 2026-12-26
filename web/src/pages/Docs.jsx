import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Markdown } from '../components/Markdown.jsx';
import { Card, Empty, Loading, UserLink } from '../components/Common.jsx';
import { get } from '../api.js';

// 底栏静态页：内容由超管在「管理面板 → 站点设置」里维护（Markdown）。
const DOC_TITLES = { help: '帮助中心', terms: '用户协议', privacy: '隐私政策' };

export function DocPage({ kind = 'help' }) {
  const [docs, setDocs] = useState(null);
  useEffect(() => { get('/docs').then(setDocs).catch(() => setDocs({})); }, []);
  const text = String(docs?.[kind] || '');
  return <Card title={DOC_TITLES[kind] || '文档'}>
    {!docs ? <Loading /> : text.trim()
      ? <Markdown text={text} />
      : <div className="empty">
        这一页还没有内容。超级管理员可以在「管理面板 → 站点设置」里用 Markdown 编写「{DOC_TITLES[kind]}」。
      </div>}
  </Card>;
}

const STAFF_LEVEL = { super: '超级管理员', senior: '高级管理', admin: '管理员' };
const STAFF_TAG = { super: 'red', senior: 'blue', admin: 'green' };

export function StaffPage() {
  const [rows, setRows] = useState(null);
  useEffect(() => { get('/staff').then(d => setRows(d.rows || [])).catch(() => setRows([])); }, []);
  return <Card title="管理名单">
    <p className="meta" style={{ marginTop: 0 }}>按身份排列：超级管理员 → 高级管理 → 管理员。「权限」列列出身份之外具体持有的管理项，职责与权限范围以「权限分配」为准。</p>
    {!rows ? <Loading /> : rows.length ? <div className="table-wrap"><table className="tbl">
      <thead><tr><th style={{ width: 70 }}>UID</th><th style={{ width: 180 }}>用户名</th><th style={{ width: 110 }}>身份</th><th>权限</th><th style={{ width: 80 }}>Rating</th></tr></thead>
      <tbody>{rows.map(u => <tr key={u.uid}>
        <td className="num">{u.uid}</td>
        <td><UserLink uid={u.uid} name={u.username} avatar={u.avatar} /></td>
        <td><span className={`tag ${STAFF_TAG[u.level] || ''}`}>{STAFF_LEVEL[u.level] || u.level || '管理员'}</span></td>
        <td className="meta">{u.level === 'super' ? '全部权限' : (u.perm_names?.length ? u.perm_names.join('、') : '—')}</td>
        <td className="num">{u.rating}</td>
      </tr>)}</tbody>
    </table></div> : <Empty text="暂无管理成员" />}
  </Card>;
}

export function AboutPage() {
  return <Card title="关于 hywOJ">
    <Markdown text={[
      '**hywOJ** 是一个面向校内训练与自学的在线评测系统，支持 C++14 / Python 3 / ++C 三种语言、',
      '题目与题单、比赛与排行榜、讨论与题解、工单与私信、冬日绘版等功能。',
      '',
      '- 技术栈：Node.js 22 + React 19 + SQLite，评测沙箱使用 Linux namespace 隔离',
      '- 开源协议：MIT',
      '- 源码：<https://github.com/traveler-end-future/hywOJ>',
      '',
      '> 题目内容与测试数据由出题人维护；如有问题请通过工单反馈。',
    ].join('\n')} />
  </Card>;
}

// 底栏的几个静态页共用一个按需加载的 chunk。
export default function DocsApp() {
  const { pathname } = useLocation();
  if (pathname === '/staff') return <StaffPage />;
  if (pathname === '/about') return <AboutPage />;
  if (pathname === '/terms') return <DocPage kind="terms" />;
  if (pathname === '/privacy') return <DocPage kind="privacy" />;
  return <DocPage kind="help" />;
}
