//! Minimal, zero-dependency Node-API (N-API v8) dynamic binding for Windows MSVC.
//!
//! Fallibly resolves `napi_*` C-ABI symbols from the hosting process (`node.exe`, `node.dll`,
//! or `libnode.dll` for Electron/embedded hosts) with ZERO panics across the FFI boundary.

#![allow(non_camel_case_types)]

use std::ffi::{c_char, c_void, CString};
use std::ptr;
use std::sync::OnceLock;

#[cfg(windows)]
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};

pub type napi_env = *mut c_void;
pub type napi_value = *mut c_void;
pub type napi_callback_info = *mut c_void;
pub type napi_status = i32;
pub type napi_callback = unsafe extern "C" fn(napi_env, napi_callback_info) -> napi_value;

pub const NAPI_OK: napi_status = 0;

struct NapiTable {
    create_function: unsafe extern "C" fn(
        napi_env,
        *const c_char,
        usize,
        napi_callback,
        *mut c_void,
        *mut napi_value,
    ) -> napi_status,
    set_named_property:
        unsafe extern "C" fn(napi_env, napi_value, *const c_char, napi_value) -> napi_status,
    get_cb_info: unsafe extern "C" fn(
        napi_env,
        napi_callback_info,
        *mut usize,
        *mut napi_value,
        *mut napi_value,
        *mut *mut c_void,
    ) -> napi_status,
    get_value_string_utf8:
        unsafe extern "C" fn(napi_env, napi_value, *mut c_char, usize, *mut usize) -> napi_status,
    create_string_utf8:
        unsafe extern "C" fn(napi_env, *const c_char, usize, *mut napi_value) -> napi_status,
    throw_error: unsafe extern "C" fn(napi_env, *const c_char, *const c_char) -> napi_status,
}

static NAPI: OnceLock<Option<NapiTable>> = OnceLock::new();

#[cfg(windows)]
unsafe fn resolve_host_module() -> Option<*mut c_void> {
    let candidates: [Option<&str>; 3] = [None, Some("node.dll"), Some("libnode.dll")];
    for cand in candidates {
        let hmod = match cand {
            None => GetModuleHandleW(ptr::null()),
            Some(dll) => {
                let w: Vec<u16> = dll.encode_utf16().chain(std::iter::once(0)).collect();
                GetModuleHandleW(w.as_ptr())
            }
        };
        if !hmod.is_null() && GetProcAddress(hmod, b"napi_create_function\0".as_ptr()).is_some() {
            return Some(hmod);
        }
    }
    None
}

#[cfg(windows)]
pub unsafe fn init_napi_table() -> bool {
    let table_opt = NAPI.get_or_init(|| {
        let hmod = resolve_host_module()?;
        let load = |name: &[u8]| -> Option<*const c_void> {
            GetProcAddress(hmod, name.as_ptr()).map(|f| f as *const c_void)
        };
        Some(NapiTable {
            create_function: std::mem::transmute(load(b"napi_create_function\0")?),
            set_named_property: std::mem::transmute(load(b"napi_set_named_property\0")?),
            get_cb_info: std::mem::transmute(load(b"napi_get_cb_info\0")?),
            get_value_string_utf8: std::mem::transmute(load(b"napi_get_value_string_utf8\0")?),
            create_string_utf8: std::mem::transmute(load(b"napi_create_string_utf8\0")?),
            throw_error: std::mem::transmute(load(b"napi_throw_error\0")?),
        })
    });
    table_opt.is_some()
}

#[cfg(not(windows))]
pub unsafe fn init_napi_table() -> bool {
    false
}

fn get_table() -> Option<&'static NapiTable> {
    NAPI.get().and_then(|o| o.as_ref())
}

pub unsafe fn export_fn(
    env: napi_env,
    exports: napi_value,
    name: &str,
    cb: napi_callback,
) -> bool {
    let Some(t) = get_table() else {
        return false;
    };
    let Ok(cname) = CString::new(name) else {
        return false;
    };
    let mut fn_val: napi_value = ptr::null_mut();
    if (t.create_function)(env, cname.as_ptr(), name.len(), cb, ptr::null_mut(), &mut fn_val)
        != NAPI_OK
    {
        return false;
    }
    (t.set_named_property)(env, exports, cname.as_ptr(), fn_val) == NAPI_OK
}

pub unsafe fn get_arg_string(env: napi_env, info: napi_callback_info) -> Result<String, String> {
    let Some(t) = get_table() else {
        return Err("N-API table not initialized".into());
    };
    let mut argc: usize = 1;
    let mut args: [napi_value; 1] = [ptr::null_mut()];
    if (t.get_cb_info)(
        env,
        info,
        &mut argc,
        args.as_mut_ptr(),
        ptr::null_mut(),
        ptr::null_mut(),
    ) != NAPI_OK
    {
        return Err("napi_get_cb_info failed".into());
    }
    if argc < 1 || args[0].is_null() {
        return Ok(String::new());
    }
    let mut str_len: usize = 0;
    if (t.get_value_string_utf8)(env, args[0], ptr::null_mut(), 0, &mut str_len) != NAPI_OK {
        return Err("Argument must be a UTF-8 string".into());
    }
    if str_len > 32 * 1024 * 1024 {
        return Err("Argument exceeds 32MB limit".into());
    }
    let mut buf = vec![0u8; str_len + 1];
    let mut copied: usize = 0;
    if (t.get_value_string_utf8)(
        env,
        args[0],
        buf.as_mut_ptr().cast::<c_char>(),
        buf.len(),
        &mut copied,
    ) != NAPI_OK
    {
        return Err("Failed to read UTF-8 string argument".into());
    }
    buf.truncate(copied);
    String::from_utf8(buf).map_err(|_| "Argument is not valid UTF-8".into())
}

pub unsafe fn create_js_string(env: napi_env, s: &str) -> napi_value {
    let Some(t) = get_table() else {
        return ptr::null_mut();
    };
    let mut out: napi_value = ptr::null_mut();
    let status = (t.create_string_utf8)(env, s.as_ptr().cast::<c_char>(), s.len(), &mut out);
    if status == NAPI_OK {
        out
    } else {
        throw_js_error(env, "NAPI_STRING_ERROR", "Failed to allocate JS UTF-8 string.")
    }
}

pub unsafe fn throw_js_error(env: napi_env, code: &str, message: &str) -> napi_value {
    if let Some(t) = get_table() {
        let c_code = CString::new(code).unwrap_or_else(|_| CString::new("ENFORCER_ERROR").unwrap());
        let c_msg = CString::new(message.replace('\0', " "))
            .unwrap_or_else(|_| CString::new("Native enforcer error").unwrap());
        let _ = (t.throw_error)(env, c_code.as_ptr(), c_msg.as_ptr());
    }
    ptr::null_mut()
}
