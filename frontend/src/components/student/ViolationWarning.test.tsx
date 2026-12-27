import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ViolationWarning from './ViolationWarning';

describe('ViolationWarning', () => {
  it('shows warning count and type before the threshold', () => {
    render(<ViolationWarning type="TAB_SWITCH" count={1} threshold={3} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Warning 1 of 3');
    expect(screen.getByRole('alert')).toHaveTextContent(/tab switch detected/i);
  });

  it('flags the session for review at the threshold', () => {
    render(<ViolationWarning type="FULLSCREEN_EXIT" count={3} threshold={3} />);
    expect(screen.getByRole('alert')).toHaveTextContent('session flagged for review');
  });
});
