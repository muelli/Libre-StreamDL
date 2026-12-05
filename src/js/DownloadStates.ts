/**
 * Copyright (C) 2020 Hari Saksena <hari.mail@protonmail.ch>
 *
 * This file is part of StreamDL.
 *
 * StreamDL is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * StreamDL is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with StreamDL.  If not, see <http://www.gnu.org/licenses/>.
 *
 * @format
 */

export enum DownloadStates {
  FETCHING = 0,
  IDLE = 1,
  INITIALIZING = 2,
  STARTED = 3,
  PAUSED = 4,
  FAILED = 5,
  COMPLETED = 6,
  STOPPED = 7,
  /** Started while the maximum number of downloads was running: starts when one ends. */
  QUEUED = 8
};
