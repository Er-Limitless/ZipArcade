import React from 'react'

interface ZipArcadeLogoProps {
  size?: number
  className?: string
}

export const ZipArcadeLogo: React.FC<ZipArcadeLogoProps> = ({ size = 28, className = '' }) => {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={`drop-shadow-md select-none shrink-0 ${className}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* 3D Isometric Geometric Arcade Block */}
      {/* Top Face (Neon Molten Orange) */}
      <polygon points="50,14 88,34 50,54 12,34" fill="#FF5500" />
      <circle cx="50" cy="34" r="7" fill="none" stroke="#FFFFFF" strokeWidth="3" />
      <circle cx="50" cy="34" r="2.5" fill="#FFFFFF" />

      {/* Left Face (Vivid Electric Purple) */}
      <polygon points="12,34 50,54 50,94 12,74" fill="#8B5CF6" />
      {/* Stylized Geometric 'Z' */}
      <text
        x="31"
        y="68"
        fill="#FFFFFF"
        fontSize="18"
        fontWeight="900"
        fontFamily="sans-serif"
        textAnchor="middle"
        transform="skewY(20)"
      >
        Z
      </text>

      {/* Right Face (Deep Violet Shading) */}
      <polygon points="50,54 88,34 88,74 50,94" fill="#5B21B6" />
      {/* Right Face Speed Slashes */}
      <line x1="60" y1="58" x2="78" y2="48" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" opacity="0.8" />
      <line x1="60" y1="67" x2="78" y2="57" stroke="#FF5500" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="60" y1="76" x2="78" y2="66" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" opacity="0.8" />
    </svg>
  )
}

export default ZipArcadeLogo
