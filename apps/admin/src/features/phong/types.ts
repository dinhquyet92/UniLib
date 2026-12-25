export const SPACE_MANAGER = 'space_manager';

export interface Room {
  readonly id: string;
  readonly libraryId: string;
  readonly name: string;
  readonly capacity: number;
  readonly features: string[];
  readonly active: boolean;
  readonly openFrom: string;
  readonly openTo: string;
  readonly maxMinutes: number;
}
export interface Booking {
  readonly id: string;
  readonly roomId: string;
  readonly state: 'booked' | 'checked_in' | 'no_show' | 'cancelled';
  readonly personName: string;
  readonly personCode: string | null;
  readonly from: string;
  readonly to: string;
  readonly canCheckIn: boolean;
  readonly canMiss: boolean;
  readonly canCancel: boolean;
}
export interface Day {
  readonly date: string;
  readonly libraries: { readonly id: string; readonly name: Record<string, string> }[];
  readonly rooms: Room[];
  readonly bookings: Booking[];
}

export const STATES: Record<Booking['state'], string> = {
  booked: 'Đã đặt', checked_in: 'Đã nhận phòng', no_show: 'Không đến', cancelled: 'Đã huỷ',
};
export const nameOf = (name: Record<string, string>) => name.vi ?? Object.values(name)[0] ?? '';
