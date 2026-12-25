import type { Manifest } from '../../manifest.js';

export { CourseModule as default } from './public.js';

export const roles: Manifest['roles'] = {
  course_reserves: { order: 50, label: 'Học liệu theo học phần', perLibrary: false, about: 'Nhập học phần, đề cương và đối chiếu học liệu với kho.' },
};
