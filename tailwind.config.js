/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'nf': {
          bg: '#0A0B10',
          surface: '#11131B',
          panel: '#161824',
          card: '#1A1D2B',
          border: '#23273A',
          'border-bright': '#343B58',
          muted: '#525875',
          text: '#F4F5F8',
          'text-dim': '#9096B2',
          accent: '#FF5500',
          'accent-hover': '#FF6A1A',
          'accent-dim': '#CC4400',
          'accent-glow': '#FF7A2E',
          orange: '#FF5500',
          'orange-glow': '#FF6E1F',
          violet: '#8B5CF6',
          purple: '#9333EA',
          'purple-glow': '#A855F7',
          cyan: '#06B6D4',
          teal: '#14B8A6',
          green: '#22C55E',
          yellow: '#F59E0B',
          red: '#EF4444',
          'red-dim': '#7F1D1D',
        }
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', 'sans-serif'],
        display: ['"Chakra Petch"', 'system-ui', 'sans-serif'],
        heading: ['"Space Grotesk"', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'gradient-conic': 'conic-gradient(from 180deg at 50% 50%, var(--tw-gradient-stops))',
        'hero-gradient': 'linear-gradient(135deg, #0A0B10 0%, #11131B 50%, #161824 100%)',
        'orange-gradient': 'linear-gradient(135deg, #FF5500 0%, #FF771A 100%)',
        'purple-gradient': 'linear-gradient(135deg, #7C3AED 0%, #9333EA 100%)',
      },
      boxShadow: {
        'accent': '0 0 25px rgba(255, 85, 0, 0.25)',
        'accent-lg': '0 0 45px rgba(255, 85, 0, 0.35)',
        'purple': '0 0 25px rgba(139, 92, 246, 0.25)',
        'card': '0 4px 24px rgba(0, 0, 0, 0.5)',
        'card-hover': '0 8px 40px rgba(0, 0, 0, 0.6)',
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'spin-slow': 'spin 3s linear infinite',
        'float': 'float 6s ease-in-out infinite',
        'shimmer': 'shimmer 2s linear infinite',
        'glow': 'glow 2s ease-in-out infinite alternate',
      },
      keyframes: {
        float: {
          '0%, 100%': { transform: 'translateY(0px)' },
          '50%': { transform: 'translateY(-10px)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        glow: {
          '0%': { boxShadow: '0 0 5px rgba(79, 142, 247, 0.2)' },
          '100%': { boxShadow: '0 0 20px rgba(79, 142, 247, 0.5)' },
        }
      },
      backdropBlur: {
        xs: '2px',
      }
    },
  },
  plugins: [],
}
