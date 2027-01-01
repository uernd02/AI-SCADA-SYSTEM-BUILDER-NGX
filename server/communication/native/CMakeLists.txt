cmake_minimum_required(VERSION 3.20)
project(ngx_ethercat_worker C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)

# Allow passing a local SOEM v2.0.1 checkout (-DSOEM_SOURCE_DIR=...) for offline builds,
# otherwise fetch SOEM v2.0.1 automatically.
set(SOEM_BUILD_SAMPLES OFF CACHE BOOL "" FORCE)
set(EC_TIMEOUTRET "50000" CACHE STRING "" FORCE)
set(EC_TIMEOUTSAFE "60000" CACHE STRING "" FORCE)
set(EC_TIMEOUTEEP "100000" CACHE STRING "" FORCE)
set(EC_TIMEOUTTXM "100000" CACHE STRING "" FORCE)
set(EC_PRIMARY_MAC "02:01:01:01:01:01" CACHE STRING "" FORCE)
if(DEFINED SOEM_SOURCE_DIR AND EXISTS "${SOEM_SOURCE_DIR}/CMakeLists.txt")
  add_subdirectory("${SOEM_SOURCE_DIR}" "${CMAKE_CURRENT_BINARY_DIR}/soem" EXCLUDE_FROM_ALL)
else()
  include(FetchContent)
  FetchContent_Declare(soem
    GIT_REPOSITORY https://github.com/OpenEtherCATsociety/SOEM.git
    GIT_TAG v2.0.1
    GIT_SHALLOW TRUE
  )
  FetchContent_MakeAvailable(soem)
endif()

if(WIN32)
  # Use our enhanced win32_nicdrv.c (includes automatic USB Ethernet RX-coalescing NOP flush)
  get_target_property(SOEM_SRCS soem SOURCES)
  list(FILTER SOEM_SRCS EXCLUDE REGEX "oshw/win32/nicdrv\\.c$")
  set_target_properties(soem PROPERTIES SOURCES "${SOEM_SRCS};${CMAKE_CURRENT_SOURCE_DIR}/win32_nicdrv.c")
endif()

add_executable(ethercat-worker ethercat-worker.c)
target_link_libraries(ethercat-worker PRIVATE soem)

if(WIN32)
  target_compile_definitions(ethercat-worker PRIVATE _CRT_SECURE_NO_WARNINGS)
  if(MSVC)
    target_compile_options(ethercat-worker PRIVATE /W3)
    target_link_libraries(ethercat-worker PRIVATE delayimp.lib)
    target_link_options(ethercat-worker PRIVATE /DELAYLOAD:wpcap.dll)
  endif()
else()
  target_compile_options(ethercat-worker PRIVATE -Wall -Wextra)
  target_link_libraries(ethercat-worker PRIVATE pthread)
endif()
