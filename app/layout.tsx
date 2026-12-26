import './globals.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'Website Tester', description: 'Check your website for slow pages, errors and SEO problems.' };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
