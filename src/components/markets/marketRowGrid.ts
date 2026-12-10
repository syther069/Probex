/**
 * Column template shared by the rows and the header. Mobile: title, then price, AI forecast and closes in.
 * lg adds the trade buttons; 2xl adds volume (the live activity column takes the room at xl).
 */
export const MARKET_ROW_GRID =
  'grid grid-cols-3 gap-x-4 gap-y-3 lg:grid-cols-[minmax(0,1fr)_130px_120px_100px_164px] lg:items-center lg:gap-x-5 2xl:grid-cols-[minmax(0,1fr)_130px_120px_100px_100px_164px]';
