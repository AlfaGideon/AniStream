//! A tiny bump-allocated Vec.
//!
//! The wasm build has no allocator (no_std, no global alloc), but the JSON tree
//! needs a growable arena. This Vec allocates from a fixed static slab, which
//! keeps memory use bounded and predictable — the catalogue logic never needs
//! more than a few thousand nodes per call.

use core::cell::UnsafeCell;

const SLAB_BYTES: usize = 3 * 1024 * 1024;
const HEADER: usize = core::mem::size_of::<usize>();

// The bump arena is a fixed slab. The wasm build is single threaded, so a
// `static` is exactly right there; the native build runs `cargo test` in
// parallel threads, and a shared slab made concurrent parses corrupt each
// other (the tests failed at random). The host build therefore gets one arena
// per thread.
#[cfg(feature = "wasm")]
mod arena {
    use core::cell::UnsafeCell;

    #[repr(C, align(8))]
    struct Slab(UnsafeCell<[u8; super::SLAB_BYTES]>);

    // SAFETY: wasm is single-threaded; every access happens inside one exported
    // call (the JS bridge never re-enters while a call is in flight).
    unsafe impl Sync for Slab {}

    static SLAB: Slab = Slab(UnsafeCell::new([0u8; super::SLAB_BYTES]));
    static mut OFFSET: usize = 0;

    #[allow(static_mut_refs)]
    pub fn base() -> *mut u8 {
        SLAB.0.get() as *mut u8
    }

    pub fn offset() -> usize {
        unsafe { OFFSET }
    }

    pub fn set_offset(value: usize) {
        unsafe { OFFSET = value; }
    }
}

#[cfg(not(feature = "wasm"))]
mod arena {
    use core::cell::{Cell, UnsafeCell};

    thread_local! {
        static SLAB: UnsafeCell<[u8; super::SLAB_BYTES]> = const { UnsafeCell::new([0u8; super::SLAB_BYTES]) };
        static OFFSET: Cell<usize> = const { Cell::new(0) };
    }

    pub fn base() -> *mut u8 {
        SLAB.with(|slab| slab.get() as *mut u8)
    }

    pub fn offset() -> usize {
        OFFSET.with(|offset| offset.get())
    }

    pub fn set_offset(value: usize) {
        OFFSET.with(|offset| offset.set(value));
    }
}

pub struct Vec<T: Copy> {
    ptr: *mut T,
    len: usize,
    cap: usize,
    owns: bool,
}

impl<T: Copy> Vec<T> {
    pub fn with_capacity(capacity: usize) -> Vec<T> {
        let bytes = capacity.saturating_mul(core::mem::size_of::<T>());
        Vec { ptr: unsafe { alloc_raw(bytes) } as *mut T, len: 0, cap: capacity, owns: true }
    }

    /// Wraps caller-provided storage (used for the JS-owned output buffer).
    pub fn from_raw(ptr: *mut T, cap: usize) -> Vec<T> {
        Vec { ptr, len: 0, cap, owns: false }
    }

    pub fn len(&self) -> usize { self.len }
    pub fn cap(&self) -> usize { self.cap }
    pub fn is_full(&self) -> bool { self.len >= self.cap }

    /// Keeps the allocation but forgets the elements (used when a parser is
    /// reused for the next payload, e.g. the detail card's episode list).
    pub fn len_reset(&mut self) { self.len = 0; }
    pub fn is_empty(&self) -> bool { self.len == 0 }

    pub fn push(&mut self, value: T) {
        if self.len == self.cap {
            if !self.owns { return; }
            let grown = (self.cap * 2).max(8);
            let bytes = grown * core::mem::size_of::<T>();
            let fresh = unsafe { alloc_raw(bytes) } as *mut T;
            if fresh.is_null() { return; }
            for index in 0..self.len {
                unsafe { core::ptr::write(fresh.add(index), *self.ptr.add(index)); }
            }
            self.ptr = fresh;
            self.cap = grown;
        }
        if self.ptr.is_null() { return; }
        unsafe { core::ptr::write(self.ptr.add(self.len), value); }
        self.len += 1;
    }

    pub fn get(&self, index: usize) -> Option<&T> {
        if index < self.len { unsafe { Some(&*self.ptr.add(index)) } } else { None }
    }

    pub fn get_mut(&mut self, index: usize) -> Option<&mut T> {
        if index < self.len { unsafe { Some(&mut *self.ptr.add(index)) } } else { None }
    }

    pub fn as_slice(&self) -> &[T] {
        if self.ptr.is_null() { return &[]; }
        unsafe { core::slice::from_raw_parts(self.ptr, self.len) }
    }

    pub fn as_mut_slice(&mut self) -> &mut [T] {
        if self.ptr.is_null() { return &mut []; }
        unsafe { core::slice::from_raw_parts_mut(self.ptr, self.len) }
    }
}

impl<T: Copy> core::ops::Index<usize> for Vec<T> {
    type Output = T;
    fn index(&self, index: usize) -> &T {
        self.get(index).expect("index out of bounds")
    }
}

impl<T: Copy> core::ops::IndexMut<usize> for Vec<T> {
    fn index_mut(&mut self, index: usize) -> &mut T {
        self.get_mut(index).expect("index out of bounds")
    }
}

impl<T: Copy> core::iter::FromIterator<T> for Vec<T> {
    fn from_iter<I: IntoIterator<Item = T>>(iter: I) -> Self {
        let mut vec = Vec::with_capacity(8);
        for value in iter { vec.push(value); }
        vec
    }
}

impl<T: Copy> Default for Vec<T> {
    fn default() -> Self { Vec { ptr: core::ptr::null_mut(), len: 0, cap: 0, owns: false } }
}

/// Resets the slab. Called at the start of every exported wasm call.
pub fn reset() {
    arena::set_offset(0);
}

unsafe fn alloc_raw(bytes: usize) -> *mut u8 {
    let aligned = (bytes + 7) & !7usize;
    let base = arena::base();
    let offset = arena::offset();
    if offset + aligned + HEADER > SLAB_BYTES {
        return core::ptr::null_mut();
    }
    arena::set_offset(offset + aligned + HEADER);
    // Keep the size so callers could reclaim; a bump allocator only grows until reset().
    let block = base.add(offset);
    core::ptr::write(block as *mut usize, aligned);
    block.add(HEADER)
}
