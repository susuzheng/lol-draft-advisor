import React, { useEffect, useState } from 'react';

interface PortraitProps {
  src?: string;
  name?: string;
  size: number;
  className?: string;
  title?: string;
}

/**
 * Crisp champion portrait: crops the Data Dragon bevel, adds a 1px inner hairline ring,
 * and falls back to a quiet initial tile when the icon is missing or fails to load.
 */
export const Portrait: React.FC<PortraitProps> = ({ src, name, size, className, title }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const style: React.CSSProperties = { width: size, height: size };
  const extra = className ? ` ${className}` : '';

  if (!src || failed) {
    return (
      <span className={`portrait portrait--empty${extra}`} style={style} title={title} aria-hidden>
        {(name ?? '?').slice(0, 1)}
      </span>
    );
  }

  return (
    <span className={`portrait${extra}`} style={style} title={title}>
      <img src={src} alt={name ?? ''} draggable={false} onError={() => setFailed(true)} />
    </span>
  );
};
