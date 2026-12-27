import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import DifficultyBadge from './DifficultyBadge';

describe('DifficultyBadge', () => {
  it('renders known levels', () => {
    render(<DifficultyBadge level="hard" />);
    expect(screen.getByText(/Hard/)).toBeTruthy();
  });
  it('never crashes on missing level from live payloads', () => {
    render(<DifficultyBadge level={undefined} />);
    expect(screen.getByText(/—/)).toBeTruthy();
  });
});
