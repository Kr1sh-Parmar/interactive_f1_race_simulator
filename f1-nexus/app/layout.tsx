import type { Metadata } from 'next';
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Sans_Condensed } from 'next/font/google';
import './globals.css';

// Plex was drawn as an industrial/instrumentation type system — the right register for a
// race control screen, and it covers all three roles from one family.
const plexSans = IBM_Plex_Sans({
  variable: '--font-plex-sans',
  subsets: ['latin'],
  weight: ['400', '500', '600'],
});

const plexCondensed = IBM_Plex_Sans_Condensed({
  variable: '--font-plex-condensed',
  subsets: ['latin'],
  weight: ['500', '600', '700'],
});

const plexMono = IBM_Plex_Mono({
  variable: '--font-plex-mono',
  subsets: ['latin'],
  weight: ['400', '500', '600'],
});

export const metadata: Metadata = {
  title: 'F1 Nexus — Race Control',
  description:
    'Interactive Formula 1 race replay, live timing and telemetry, rebuilt from real session data.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body
        className={`${plexSans.variable} ${plexCondensed.variable} ${plexMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
