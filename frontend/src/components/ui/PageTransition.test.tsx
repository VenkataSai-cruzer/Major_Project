import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import PageTransition from './PageTransition';

describe('PageTransition', () => {
  it('renders the page and resets scroll on navigation', async () => {
    const scrollTo = vi.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    render(
      <MemoryRouter initialEntries={['/one']}>
        <Link to="/two">Go</Link>
        <PageTransition>
          <Routes>
            <Route path="/one" element={<p>Page one</p>} />
            <Route path="/two" element={<p>Page two</p>} />
          </Routes>
        </PageTransition>
      </MemoryRouter>,
    );
    expect(screen.getByText('Page one')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Go'));
    expect(screen.getByText('Page two')).toBeInTheDocument();
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0, behavior: 'auto' });
  });
});
