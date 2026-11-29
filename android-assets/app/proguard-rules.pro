-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod

-keepclassmembers enum * {
    public static **[] values();
    public static ** valueOf(java.lang.String);
}

-keep class app.tauri.** { *; }
-keep class com.malikhw47.cheslan.** { *; }
-keepclasseswithmembernames class * {
    native <methods>;
}