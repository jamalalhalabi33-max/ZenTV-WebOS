import React from 'react';

interface ZenSwitchProps {
  checked: boolean;
  onToggle?: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}

export const ZenSwitch: React.FC<ZenSwitchProps> = ({
  checked,
  disabled = false,
}) => {
  return (
    <span
      aria-hidden="true"
      className={`relative inline-flex h-7 w-13 shrink-0 items-center rounded-full border transition-colors duration-200 ${
        checked
          ? 'border-[#D4AF37] bg-[#D4AF37]/25'
          : 'border-[#3A3730] bg-[#141311]'
      } ${disabled ? 'opacity-50' : ''}`}
    >
      <span
        className={`inline-block h-5 w-5 rounded-full transition-transform duration-200 ${
          checked
            ? 'translate-x-7 bg-[#D4AF37] shadow-[0_0_12px_rgba(212,175,55,0.55)]'
            : 'translate-x-1 bg-[#7A7872]'
        }`}
      />
    </span>
  );
};
