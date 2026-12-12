import React from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../components/Common.jsx';

export default function NotFound() {
  return <Card><div className="empty">
    <div style={{ fontSize: 64, fontWeight: 800, color: 'var(--primary)' }}>404</div>
    <p>这个页面走丢了。</p>
    <Link to="/" className="btn primary">返回首页</Link>
  </div></Card>;
}
