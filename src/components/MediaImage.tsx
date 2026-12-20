import React, { useState } from 'react';
import { Tv, Film, Clapperboard } from 'lucide-react';
import type { StalkerMediaType } from '../types';

interface MediaImageProps {
  src: string | null | undefined;
  alt: string;
  mediaType?: StalkerMediaType;
  className?: string;
  fit?: 'contain' | 'cover';
}

export const MediaImage: React.FC<MediaImageProps> = ({
  src,
  alt,
  mediaType = 'itv',
  className = '',
  fit = 'contain',
}) => {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    const FallbackIcon = mediaType === 'vod' ? Film : mediaType === 'series' ? Clapperboard : Tv;
    return (
      <div
        className={`flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#23201A] via-[#1A1815] to-[#131210] text-[#7A7872] ${className}`}
      >
        <FallbackIcon className="h-8 w-8 text-[#8C6D33]/70" strokeWidth={1.6} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      loading="lazy"
      onError={() => setFailed(true)}
      className={`h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain'} ${className}`}
    />
  );
};
